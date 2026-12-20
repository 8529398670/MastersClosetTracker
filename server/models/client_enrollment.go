package models

import (
	rand "crypto/rand"
	errors "errors"
	fmt "fmt"
	big "math/big"
	sort "sort"
	strings "strings"
	time "time"
	unicode "unicode"

	db "github.com/8529398670/MastersClosetTracker/server/db"
	encryption "github.com/8529398670/MastersClosetTracker/server/encryption"
)

// A client enrollment is how a laptop client signs itself in. The Account
// screen makes one and shows a one-line command and a 4-digit PIN. The command
// fetches the program once, through a short-lived link; the server writes the
// closet's address and a token into the end of that copy (routes/client.go).
// The token alone signs nothing in: the program also needs the PIN, typed in
// the browser on that laptop, and ClientPinTries wrong PINs spend it.
//
// It is separate from a login link on purpose: setting up a laptop must not
// cancel a link the account is holding (IssueLoginLink keeps one per account),
// and an account may hold several enrollments, one per computer being set up.
//
// The link and the token are each "<id>.<secret>". Only sha256s of the
// secrets are stored, the id is the record's key, and the secrets are random,
// so there is nothing to brute force there and one lookup decides.

const (
	// ClientEnrollmentTTL is how long a laptop has to be set up.
	ClientEnrollmentTTL = 7 * 24 * time.Hour
	// ClientFetchTTL is how long the command's link fetches the program.
	ClientFetchTTL = time.Hour
	// ClientPinTries is how many wrong PINs spend a token.
	ClientPinTries = 5
	// ClientNameMax is how much of the computer's name is kept.
	ClientNameMax = 60
)

var (
	// ErrClientEnrollmentInvalid answers every way a link or token can fail:
	// unknown, used, expired, out of PIN tries, or its account gone or
	// disabled.
	ErrClientEnrollmentInvalid = errors.New( "client enrollment is invalid, expired, or already used" )
	// ErrClientEnrollmentPin is a right token with a wrong PIN, with tries
	// left.
	ErrClientEnrollmentPin = errors.New( "client enrollment PIN is wrong" )
	ErrClientEnrollmentNotFound = errors.New( "client enrollment not found" )
)

// ClientEnrollment is one outstanding or spent enrollment.
type ClientEnrollment struct {
	ID     string `json:"id"`
	UserID uint64 `json:"user_id"`
	OS     string `json:"os"`
	// FetchHash is the link's secret, until the program is fetched.
	FetchHash string `json:"fetch_hash,omitempty"`
	// SecretHash is the token's secret, made when the program is fetched.
	SecretHash string     `json:"secret_hash,omitempty"`
	PinHash    string     `json:"pin_hash"`
	Tries      int        `json:"tries,omitempty"`
	CreatedAt  time.Time  `json:"created_at"`
	ExpiresAt  time.Time  `json:"expires_at"`
	FetchedAt  *time.Time `json:"fetched_at,omitempty"`
	UsedAt     *time.Time `json:"used_at,omitempty"`
}

// ClientEnrollmentInfo is an enrollment as the account's list shows it: never
// a secret or the PIN.
type ClientEnrollmentInfo struct {
	ID        string    `json:"id"`
	OS        string    `json:"os" jsonschema_description:"Which computer it is for: windows, macos-arm64, macos-intel or linux."`
	Fetched   bool      `json:"fetched" jsonschema_description:"Whether the command fetched the program yet."`
	CreatedAt time.Time `json:"created_at"`
	ExpiresAt time.Time `json:"expires_at"`
}

func ( ClientEnrollmentInfo ) APIName() ( name string ) { name = "ClientEnrollment"; return }

func ( ClientEnrollmentInfo ) APIDoc() ( text string ) {
	text = "A laptop client being set up that has not signed in yet. It works once, with its PIN, until it expires."
	return
}

// Usable is whether it could still sign a client in.
func ( enrollment *ClientEnrollment ) Usable( now time.Time ) ( result bool ) {
	result = enrollment.UsedAt == nil && enrollment.Tries < ClientPinTries && now.After( enrollment.ExpiresAt ) == false
	return
}

func ( enrollment *ClientEnrollment ) Info() ( info ClientEnrollmentInfo ) {
	info = ClientEnrollmentInfo{ ID: enrollment.ID , OS: enrollment.OS , Fetched: enrollment.FetchedAt != nil , CreatedAt: enrollment.CreatedAt , ExpiresAt: enrollment.ExpiresAt }
	return
}

func clientPinHash( id string , pin string ) ( hash string ) {
	hash = encryption.Sha256Hex( "client-pin:" + id + ":" + pin )
	return
}

// newClientPin is four random digits.
func newClientPin() ( pin string , err error ) {
	number , err := rand.Int( rand.Reader , big.NewInt( 10000 ) )
	if err != nil { return }
	pin = fmt.Sprintf( "%04d" , number.Int64() )
	return
}

// IssueClientEnrollment makes an enrollment for the account and returns its
// link and PIN, once.
func IssueClientEnrollment( store *db.Store , user_id uint64 , os_key string , ttl time.Duration ) ( link string , pin string , info ClientEnrollmentInfo , err error ) {
	id := encryption.GenerateURLToken( 12 )
	secret := encryption.GenerateURLToken( 24 )
	if pin , err = newClientPin(); err != nil { return }
	now := time.Now().UTC()
	enrollment := &ClientEnrollment{
		ID:        id,
		UserID:    user_id,
		OS:        os_key,
		FetchHash: encryption.Sha256Hex( secret ),
		PinHash:   clientPinHash( id , pin ),
		CreatedAt: now,
		ExpiresAt: now.Add( ttl ),
	}
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		owner := &User{}
		if tx_err = tx.Get( db.BucketUsers , encryption.Uint64ToBytes( user_id ) , owner ); tx_err != nil { return }
		tx_err = tx.Put( db.BucketClientEnrollments , []byte( id ) , enrollment )
		return
	} )
	if err != nil { pin = ""; return }
	link = joinCredential( store , id , secret )
	info = enrollment.Info()
	return
}

// FetchClientEnrollment spends a link, within ClientFetchTTL, and answers the
// token to write into the program and which program it is for.
func FetchClientEnrollment( store *db.Store , link string ) ( token string , os_key string , err error ) {
	id , secret , ok := splitCredential( store , link )
	if ok == false {
		err = ErrClientEnrollmentInvalid
		return
	}
	made := encryption.GenerateURLToken( 24 )
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		enrollment := &ClientEnrollment{}
		now := time.Now().UTC()
		if tx.Get( db.BucketClientEnrollments , []byte( id ) , enrollment ) != nil ||
			enrollment.Usable( now ) == false || enrollment.FetchHash == "" ||
			now.After( enrollment.CreatedAt.Add( ClientFetchTTL ) ) ||
			encryption.ConstantTimeEqual( enrollment.FetchHash , encryption.Sha256Hex( secret ) ) == false {
			tx_err = ErrClientEnrollmentInvalid
			return
		}
		owner := &User{}
		if tx.Get( db.BucketUsers , encryption.Uint64ToBytes( enrollment.UserID ) , owner ) != nil || owner.Disabled() {
			tx_err = ErrClientEnrollmentInvalid
			return
		}
		enrollment.FetchHash = ""
		enrollment.SecretHash = encryption.Sha256Hex( made )
		enrollment.FetchedAt = &now
		tx_err = tx.Put( db.BucketClientEnrollments , []byte( id ) , enrollment )
		os_key = enrollment.OS
		return
	} )
	if err != nil { os_key = ""; return }
	token = joinCredential( store , id , made )
	return
}

// ClientSessionLabel is the name a client's session gets on the account's
// devices list: the computer's name, cut to ClientNameMax printable
// characters.
func ClientSessionLabel( name string ) ( label string ) {
	cleaned := strings.Map( func( r rune ) rune {
		if unicode.IsPrint( r ) == false { return -1 }
		return r
	} , name )
	cleaned = strings.TrimSpace( cleaned )
	runes := []rune( cleaned )
	if len( runes ) > ClientNameMax { cleaned = strings.TrimSpace( string( runes[ :ClientNameMax ] ) ) }
	label = "Laptop client (" + cleaned + ")"
	if cleaned == "" { label = "Laptop client" }
	return
}

// RedeemClientEnrollment spends a token, with its PIN, and makes the session
// it grants, in one transaction, so two requests with the same token cannot
// both get one and an account disabled meanwhile is refused. A wrong PIN
// counts a try and answers ErrClientEnrollmentPin with the tries left; the
// last one spends the token. The session is the one a login link makes, minus
// the two-factor question: the token was made by a signed-in account, which
// has already answered it. The session's device name is the computer's.
func RedeemClientEnrollment( store *db.Store , credential string , pin string , name string ) ( user_id uint64 , session_credential string , left int , err error ) {
	id , secret , ok := splitCredential( store , credential )
	if ok == false {
		err = ErrClientEnrollmentInvalid
		return
	}
	wrong := false
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		enrollment := &ClientEnrollment{}
		if tx.Get( db.BucketClientEnrollments , []byte( id ) , enrollment ) != nil ||
			enrollment.Usable( time.Now().UTC() ) == false || enrollment.SecretHash == "" ||
			encryption.ConstantTimeEqual( enrollment.SecretHash , encryption.Sha256Hex( secret ) ) == false {
			tx_err = ErrClientEnrollmentInvalid
			return
		}
		owner := &User{}
		if tx.Get( db.BucketUsers , encryption.Uint64ToBytes( enrollment.UserID ) , owner ) != nil || owner.Disabled() {
			tx_err = ErrClientEnrollmentInvalid
			return
		}
		// The try is kept: this transaction ends without an error.
		if encryption.ConstantTimeEqual( enrollment.PinHash , clientPinHash( id , pin ) ) == false {
			enrollment.Tries++
			wrong , left = true , ClientPinTries - enrollment.Tries
			tx_err = tx.Put( db.BucketClientEnrollments , []byte( id ) , enrollment )
			return
		}
		now := time.Now().UTC()
		enrollment.UsedAt = &now
		if tx_err = tx.Put( db.BucketClientEnrollments , []byte( id ) , enrollment ); tx_err != nil { return }
		session_id , created , session := newSession( store , owner.ID , PermanentSessionLife )
		session.Permanent = true
		session.Label = ClientSessionLabel( name )
		if tx_err = tx.Put( db.BucketSessions , []byte( session_id ) , session ); tx_err != nil { return }
		user_id , session_credential = owner.ID , created
		return
	} )
	if err == nil && wrong {
		err = ErrClientEnrollmentPin
		if left <= 0 { err , left = ErrClientEnrollmentInvalid , 0 }
	}
	if err != nil { user_id , session_credential = 0 , "" }
	return
}

// ListClientEnrollments is the account's enrollments that could still sign a client
// in, newest first.
func ListClientEnrollments( store *db.Store , user_id uint64 ) ( list []ClientEnrollmentInfo , err error ) {
	list = []ClientEnrollmentInfo{}
	now := time.Now().UTC()
	err = store.ForEach( db.BucketClientEnrollments , func() any { return &ClientEnrollment{} } ,
		func( key []byte , item any ) bool {
			enrollment := item.( *ClientEnrollment )
			if enrollment.UserID == user_id && enrollment.Usable( now ) { list = append( list , enrollment.Info() ) }
			return true
		} )
	sort.Slice( list , func( a int , b int ) ( less bool ) {
		less = list[ a ].CreatedAt.After( list[ b ].CreatedAt )
		return
	} )
	return
}

// RevokeClientEnrollment deletes one of the account's own outstanding tokens.
// ErrClientEnrollmentNotFound for someone else's, a spent one or an unknown id.
func RevokeClientEnrollment( store *db.Store , user_id uint64 , id string ) ( err error ) {
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		enrollment := &ClientEnrollment{}
		if tx.Get( db.BucketClientEnrollments , []byte( id ) , enrollment ) != nil ||
			enrollment.UserID != user_id || enrollment.Usable( time.Now().UTC() ) == false {
			tx_err = ErrClientEnrollmentNotFound
			return
		}
		tx_err = tx.Delete( db.BucketClientEnrollments , []byte( id ) )
		return
	} )
	return
}

// PurgeClientEnrollments drops tokens that can no longer be used: spent or
// expired. Both are refused the same way whether kept or not.
func PurgeClientEnrollments( store *db.Store ) ( removed int , err error ) {
	now := time.Now().UTC()
	removed , err = store.DeleteWhere( db.BucketClientEnrollments ,
		func() any { return &ClientEnrollment{} } ,
		func( key []byte , item any ) bool {
			return item.( *ClientEnrollment ).Usable( now ) == false
		} )
	return
}

// ClientEnrollmentOS is which program an enrollment is for, or "" for an
// unknown id. It tells nothing a link's id does not: the os is in the command.
func ClientEnrollmentOS( store *db.Store , id string ) ( os_key string ) {
	enrollment := &ClientEnrollment{}
	if store.Read( func( tx *db.Tx ) error { return tx.Get( db.BucketClientEnrollments , []byte( id ) , enrollment ) } ) == nil { os_key = enrollment.OS }
	return
}
