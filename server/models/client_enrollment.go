package models

import (
	errors "errors"
	sort "sort"
	strings "strings"
	time "time"
	unicode "unicode"

	db "github.com/8529398670/MastersClosetTracker/server/db"
	encryption "github.com/8529398670/MastersClosetTracker/server/encryption"
)

// A client enrollment is how a downloaded laptop client signs itself in. The
// download carries a token in client.json; the program posts it once, and
// gets an ordinary session for the account that downloaded it.
//
// It is separate from a login link on purpose: downloading a program must not
// cancel a link the account is holding (IssueLoginLink keeps one per account),
// and an account may hold several enrollments, one per computer being set up.
//
// The credential is "<id>.<secret>". Only a sha256 of the secret is stored,
// the id is the record's key, and the secret is random, so there is nothing to
// brute force and one lookup decides.

const (
	// ClientEnrollmentTTL is how long a download's token works.
	ClientEnrollmentTTL = 7 * 24 * time.Hour
	// ClientNameMax is how much of the computer's name is kept.
	ClientNameMax = 60
)

var (
	// ErrClientEnrollmentInvalid answers every way a token can fail: unknown,
	// used, expired, or its account gone or disabled.
	ErrClientEnrollmentInvalid = errors.New( "client enrollment is invalid, expired, or already used" )
	ErrClientEnrollmentNotFound = errors.New( "client enrollment not found" )
)

// ClientEnrollment is one outstanding or spent token.
type ClientEnrollment struct {
	ID         string     `json:"id"`
	UserID     uint64     `json:"user_id"`
	SecretHash string     `json:"secret_hash"`
	OS         string     `json:"os"`
	CreatedAt  time.Time  `json:"created_at"`
	ExpiresAt  time.Time  `json:"expires_at"`
	UsedAt     *time.Time `json:"used_at,omitempty"`
}

// ClientEnrollmentInfo is an enrollment as the account's list shows it: never
// the secret.
type ClientEnrollmentInfo struct {
	ID        string    `json:"id"`
	OS        string    `json:"os" jsonschema_description:"Which computer the download was for: windows, macos-arm64, macos-intel or linux."`
	CreatedAt time.Time `json:"created_at"`
	ExpiresAt time.Time `json:"expires_at"`
}

func ( ClientEnrollmentInfo ) APIName() ( name string ) { name = "ClientEnrollment"; return }

func ( ClientEnrollmentInfo ) APIDoc() ( text string ) {
	text = "A laptop client download that has not signed in yet. Its token works once, until it expires."
	return
}

// Usable is whether the token could still sign a client in.
func ( enrollment *ClientEnrollment ) Usable( now time.Time ) ( result bool ) {
	result = enrollment.UsedAt == nil && now.After( enrollment.ExpiresAt ) == false
	return
}

func ( enrollment *ClientEnrollment ) Info() ( info ClientEnrollmentInfo ) {
	info = ClientEnrollmentInfo{ ID: enrollment.ID , OS: enrollment.OS , CreatedAt: enrollment.CreatedAt , ExpiresAt: enrollment.ExpiresAt }
	return
}

// IssueClientEnrollment makes a token for the account and returns it once.
func IssueClientEnrollment( store *db.Store , user_id uint64 , os_key string , ttl time.Duration ) ( credential string , info ClientEnrollmentInfo , err error ) {
	id := encryption.GenerateURLToken( 12 )
	secret := encryption.GenerateURLToken( 24 )
	now := time.Now().UTC()
	enrollment := &ClientEnrollment{
		ID:         id,
		UserID:     user_id,
		SecretHash: encryption.Sha256Hex( secret ),
		OS:         os_key,
		CreatedAt:  now,
		ExpiresAt:  now.Add( ttl ),
	}
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		owner := &User{}
		if tx_err = tx.Get( db.BucketUsers , encryption.Uint64ToBytes( user_id ) , owner ); tx_err != nil { return }
		tx_err = tx.Put( db.BucketClientEnrollments , []byte( id ) , enrollment )
		return
	} )
	if err != nil { return }
	credential = joinCredential( store , id , secret )
	info = enrollment.Info()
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

// RedeemClientEnrollment spends a token and makes the session it grants, in one
// transaction, so two requests with the same token cannot both get one and an
// account disabled meanwhile is refused. The session is the one a login link
// makes, minus the two-factor question: the token was made by a signed-in
// account, which has already answered it, and a program cannot type a code.
// The session's device name is the computer's.
func RedeemClientEnrollment( store *db.Store , credential string , name string ) ( user_id uint64 , session_credential string , err error ) {
	id , secret , ok := splitCredential( store , credential )
	if ok == false {
		err = ErrClientEnrollmentInvalid
		return
	}
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		enrollment := &ClientEnrollment{}
		if tx.Get( db.BucketClientEnrollments , []byte( id ) , enrollment ) != nil ||
			enrollment.Usable( time.Now().UTC() ) == false ||
			encryption.ConstantTimeEqual( enrollment.SecretHash , encryption.Sha256Hex( secret ) ) == false {
			tx_err = ErrClientEnrollmentInvalid
			return
		}
		owner := &User{}
		if tx.Get( db.BucketUsers , encryption.Uint64ToBytes( enrollment.UserID ) , owner ) != nil || owner.Disabled() {
			tx_err = ErrClientEnrollmentInvalid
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
	if err != nil { user_id , session_credential = 0 , "" }
	return
}

// ListClientEnrollments is the account's tokens that could still sign a client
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
