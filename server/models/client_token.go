package models

import (
	errors "errors"
	sort "sort"
	strings "strings"
	time "time"

	db "github.com/8529398670/MastersClosetTracker/server/db"
	encryption "github.com/8529398670/MastersClosetTracker/server/encryption"
)

// ClientToken is the print helper's credential (cmd/client): the one thing
// that fetches its program and the list of its hashes. It is not an API key
// and no other route believes it, so a token copied off a closet laptop
// fetches the program and nothing else: no names, no records, no metadata.
//
// There are two kinds. An install token is what an admin makes on Account
// for one install command: it works for ClientInstallTTL, and once for
// RegisterClientHelper. A helper token is what the installed helper gets for
// it, and keeps, to update itself; it works until an admin revokes it. It
// belongs to the laptop, not to the admin who made the install token.
type ClientToken struct {
	ID         string     `json:"id"`
	Kind       string     `json:"kind"`
	// Name is the computer's name, as the helper reported it.
	Name       string     `json:"name,omitempty"`
	SecretHash string     `json:"secret_hash"`
	// CreatedBy is the admin who made the install token, carried to the
	// helper token it was exchanged for.
	CreatedBy  uint64     `json:"created_by"`
	CreatedAt  time.Time  `json:"created_at"`
	ExpiresAt  *time.Time `json:"expires_at,omitempty"`
	UsedAt     *time.Time `json:"used_at,omitempty"`
	LastUsedAt *time.Time `json:"last_used_at,omitempty"`
	RevokedAt  *time.Time `json:"revoked_at,omitempty"`
}

const (
	ClientTokenInstall = "install"
	ClientTokenHelper  = "helper"

	// ClientInstallTTL is how long an install command works.
	ClientInstallTTL = 15 * time.Minute

	// ClientHelpersMax bounds the live helper tokens.
	ClientHelpersMax = 200

	// clientTokenRetention is how long a dead token's row is kept, as for
	// API keys (apiKeyRetention).
	clientTokenRetention = 30 * 24 * time.Hour

	clientTokenNameMax = 80
)

var (
	ErrClientTokenDead   = errors.New( "this print helper token does not work" )
	ErrClientHelperLimit = errors.New( "the closet already has the maximum number of print helpers -- revoke one" )
)

// Live is whether the token works right now.
func ( token *ClientToken ) Live( now time.Time ) ( live bool ) {
	if token.RevokedAt != nil { return }
	if token.ExpiresAt != nil && now.After( *token.ExpiresAt ) { return }
	if token.Kind == ClientTokenInstall && token.UsedAt != nil { return }
	live = true
	return
}

// dead is when the token stopped working, or the zero time while it works.
func ( token *ClientToken ) dead( now time.Time ) ( at time.Time ) {
	switch {
	case token.RevokedAt != nil: at = *token.RevokedAt
	case token.Kind == ClientTokenInstall && token.UsedAt != nil: at = *token.UsedAt
	case token.ExpiresAt != nil && now.After( *token.ExpiresAt ): at = *token.ExpiresAt
	}
	return
}

func newClientToken( kind string , created_by uint64 , name string ) ( token *ClientToken , secret string ) {
	secret = encryption.GenerateURLToken( 32 )
	token = &ClientToken{
		ID:         encryption.GenerateURLToken( 12 ),
		Kind:       kind,
		Name:       cleanClientName( name ),
		SecretHash: encryption.Sha256Hex( secret ),
		CreatedBy:  created_by,
		CreatedAt:  time.Now().UTC(),
	}
	return
}

// cleanClientName keeps a reported computer name short and printable.
func cleanClientName( name string ) ( clean string ) {
	clean = strings.Map( func( character rune ) rune {
		if character < 0x20 || character == 0x7f { return -1 }
		return character
	} , strings.TrimSpace( name ) )
	if runes := []rune( clean ); len( runes ) > clientTokenNameMax { clean = string( runes[ :clientTokenNameMax ] ) }
	return
}

// MintClientInstall makes an install token for one install command, and
// returns its credential, shown once.
func MintClientInstall( store *db.Store , admin_id uint64 ) ( credential string , token *ClientToken , err error ) {
	token , secret := newClientToken( ClientTokenInstall , admin_id , "" )
	expires := token.CreatedAt.Add( ClientInstallTTL )
	token.ExpiresAt = &expires
	if err = store.Put( db.BucketClientTokens , []byte( token.ID ) , token ); err != nil { return }
	credential = joinCredential( store , token.ID , secret )
	return
}

// matchClientToken is the token credential names, when its secret matches,
// whether or not it still works.
func matchClientToken( tx *db.Tx , credential string ) ( token *ClientToken ) {
	id , secret , ok := splitCredential( tx.Store() , credential )
	if ok == false { return }
	found := &ClientToken{}
	if err := tx.Get( db.BucketClientTokens , []byte( id ) , found ); err != nil { return }
	if encryption.ConstantTimeEqual( found.SecretHash , encryption.Sha256Hex( secret ) ) == false { return }
	token = found
	return
}

// LoadClientToken is the live token credential names, or nil. It records
// use at most once per apiKeyTouchInterval, as LoadAPIKey does.
func LoadClientToken( store *db.Store , credential string ) ( token *ClientToken ) {
	now := time.Now().UTC()
	store.Read( func( tx *db.Tx ) ( err error ) {
		if found := matchClientToken( tx , credential ); found != nil && found.Live( now ) { token = found }
		return
	} )
	if token == nil { return }
	if token.LastUsedAt == nil || now.Sub( *token.LastUsedAt ) >= apiKeyTouchInterval {
		store.UpdateValue( db.BucketClientTokens , []byte( token.ID ) ,
			func() any { return &ClientToken{} } ,
			func( item any ) ( mutate_err error ) {
				item.( *ClientToken ).LastUsedAt = &now
				return
			} )
		token.LastUsedAt = &now
	}
	return
}

// RegisterClientHelper spends an install token on a helper token for the
// computer called name, and returns the helper's credential. replaces, the
// credential of the helper this one is installed over, is revoked when it
// names a live helper token.
func RegisterClientHelper( store *db.Store , install_credential string , name string , replaces string ) ( credential string , helper *ClientToken , err error ) {
	now := time.Now().UTC()
	err = store.Write( func( tx *db.Tx ) ( tx_err error ) {
		install := matchClientToken( tx , install_credential )
		if install == nil || install.Kind != ClientTokenInstall || install.Live( now ) == false {
			tx_err = ErrClientTokenDead
			return
		}
		live := 0
		if tx_err = tx.ForEach( db.BucketClientTokens , func() any { return &ClientToken{} } , func( _ []byte , item any ) bool {
			if other := item.( *ClientToken ); other.Kind == ClientTokenHelper && other.Live( now ) { live++ }
			return true
		} ); tx_err != nil { return }
		old := (*ClientToken)( nil )
		if replaces != "" {
			if found := matchClientToken( tx , replaces ); found != nil && found.Kind == ClientTokenHelper && found.Live( now ) { old = found }
		}
		if old != nil {
			old.RevokedAt = &now
			if tx_err = tx.Put( db.BucketClientTokens , []byte( old.ID ) , old ); tx_err != nil { return }
			live--
		}
		if live >= ClientHelpersMax {
			tx_err = ErrClientHelperLimit
			return
		}
		install.UsedAt = &now
		if tx_err = tx.Put( db.BucketClientTokens , []byte( install.ID ) , install ); tx_err != nil { return }
		made , secret := newClientToken( ClientTokenHelper , install.CreatedBy , name )
		if tx_err = tx.Put( db.BucketClientTokens , []byte( made.ID ) , made ); tx_err != nil { return }
		helper , credential = made , joinCredential( tx.Store() , made.ID , secret )
		return
	} )
	if err != nil { credential , helper = "" , nil }
	return
}

// ListClientHelpers is every helper token, newest first, revoked ones too
// until they are purged.
func ListClientHelpers( store *db.Store ) ( helpers []*ClientToken , err error ) {
	helpers = []*ClientToken{}
	err = store.ForEach( db.BucketClientTokens , func() any { return &ClientToken{} } , func( _ []byte , item any ) bool {
		if token := item.( *ClientToken ); token.Kind == ClientTokenHelper { helpers = append( helpers , token ) }
		return true
	} )
	sort.SliceStable( helpers , func( i int , j int ) bool { return helpers[ i ].CreatedAt.After( helpers[ j ].CreatedAt ) } )
	return
}

// RevokeClientHelper ends a helper token. Revoking one already revoked
// changes nothing. db.ErrNotFound for an id that is no helper.
func RevokeClientHelper( store *db.Store , id string ) ( token *ClientToken , err error ) {
	now := time.Now().UTC()
	err = store.UpdateValue( db.BucketClientTokens , []byte( id ) ,
		func() any { return &ClientToken{} } ,
		func( item any ) ( mutate_err error ) {
			found := item.( *ClientToken )
			if found.Kind != ClientTokenHelper {
				mutate_err = db.ErrNotFound
				return
			}
			if found.RevokedAt == nil { found.RevokedAt = &now }
			token = found
			return
		} )
	if err != nil { token = nil }
	return
}

// PurgeDeadClientTokens drops tokens dead longer than clientTokenRetention,
// from the hourly purge.
func PurgeDeadClientTokens( store *db.Store ) ( removed int , err error ) {
	now := time.Now().UTC()
	removed , err = store.DeleteWhere( db.BucketClientTokens , func() any { return &ClientToken{} } , func( _ []byte , item any ) bool {
		at := item.( *ClientToken ).dead( now )
		return at.IsZero() == false && now.Sub( at ) > clientTokenRetention
	} )
	return
}
