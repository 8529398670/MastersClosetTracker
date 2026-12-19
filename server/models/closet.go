package models

import (
	errors "errors"
	time "time"

	db "github.com/8529398670/MastersClosetTracker/server/db"
	encryption "github.com/8529398670/MastersClosetTracker/server/encryption"
)

// The server's half of the closet's E2EEDB access key. The other half opens
// the records and is only ever in browsers. This half is sealed on its own,
// whatever server.encrypt_at_rest says, and never leaves the server again.

var closetKeyRecord = []byte( "key" )

// ClosetKey is the stored key. Key is sealed: read it with OpenClosetKey.
type ClosetKey struct {
	Key       string    `json:"key"`
	ExpiresAt time.Time `json:"expires_at,omitzero"`
	SavedAt   time.Time `json:"saved_at"`
	SavedBy   uint64    `json:"saved_by"`
}

// SaveClosetKey replaces this instance's key.
func SaveClosetKey( store *db.Store , api_key string , expires_at time.Time , user_id uint64 ) ( saved *ClosetKey , err error ) {
	sealed , err := encryption.ChaChaEncryptString( encryption.SubKey( store.Root() , encryption.PurposeCloset ) , api_key )
	if err != nil { return }
	saved = &ClosetKey{ Key: sealed , ExpiresAt: expires_at , SavedAt: time.Now().UTC() , SavedBy: user_id }
	err = store.Put( db.BucketCloset , closetKeyRecord , saved )
	return
}

// GetClosetKey is this instance's key record, or nil when it has none: then
// this instance has no closet.
func GetClosetKey( store *db.Store ) ( found *ClosetKey , err error ) {
	found = &ClosetKey{}
	err = store.Get( db.BucketCloset , closetKeyRecord , found )
	if errors.Is( err , db.ErrNotFound ) { found , err = nil , nil }
	return
}

// OpenClosetKey is the key itself, or "" when this instance has none.
func OpenClosetKey( store *db.Store ) ( api_key string , err error ) {
	found , err := GetClosetKey( store )
	if err != nil || found == nil { return }
	api_key , err = encryption.ChaChaDecryptBase64String( encryption.SubKey( store.Root() , encryption.PurposeCloset ) , found.Key )
	return
}

// ClosetLaptop is a browser that keeps an offline copy, and whose it is. Its
// credential outlives the sign-in, for one purpose: to be told that the
// account was disabled or deleted, so the copy must go.
type ClosetLaptop struct {
	ID         string    `json:"id"`
	UserID     uint64    `json:"user_id"`
	SecretHash string    `json:"secret_hash"`
	CreatedAt  time.Time `json:"created_at"`
}

// closetLaptopsMax is how many browsers one account is remembered on. The
// oldest go first; one forgotten is never told to clear its copy, and gets a
// new credential the next time it is used signed in.
const closetLaptopsMax = 200

func init() {
	RegisterUserDataNotCopied( "closet_laptops" , "a browser's offline copy belongs to the account that opened it" )
}

// AddClosetLaptop remembers a browser and returns its credential, shown once.
func AddClosetLaptop( store *db.Store , user_id uint64 ) ( credential string , err error ) {
	secret := encryption.GenerateURLToken( 32 )
	laptop := &ClosetLaptop{ ID: encryption.GenerateURLToken( 12 ) , UserID: user_id , SecretHash: encryption.Sha256Hex( secret ) , CreatedAt: time.Now().UTC() }
	var oldest *ClosetLaptop
	count := 0
	err = store.ForEach( db.BucketClosetLaptops , func() any { return &ClosetLaptop{} } , func( key []byte , item any ) bool {
		other := item.( *ClosetLaptop )
		if other.UserID != user_id { return true }
		count++
		if oldest == nil || other.CreatedAt.Before( oldest.CreatedAt ) { oldest = other }
		return true
	} )
	if err != nil { return }
	if count >= closetLaptopsMax {
		if err = store.Delete( db.BucketClosetLaptops , []byte( oldest.ID ) ); err != nil { return }
	}
	if err = store.Put( db.BucketClosetLaptops , []byte( laptop.ID ) , laptop ); err != nil { return }
	credential = joinCredential( store , laptop.ID , secret )
	return
}

// ClosetLaptopMustClear is whether the browser holding credential must delete
// its copy: only when it is known, and its account is disabled, expired or
// gone. A credential this database does not know (it was restored from an
// older backup, say) is no reason to delete anything.
func ClosetLaptopMustClear( store *db.Store , credential string ) ( clear bool , err error ) {
	id , secret , ok := splitCredential( store , credential )
	if ok == false { return }
	laptop := &ClosetLaptop{}
	err = store.Get( db.BucketClosetLaptops , []byte( id ) , laptop )
	if errors.Is( err , db.ErrNotFound ) {
		err = nil
		return
	}
	if err != nil || encryption.ConstantTimeEqual( laptop.SecretHash , encryption.Sha256Hex( secret ) ) == false { return }
	user , err := GetUser( store , laptop.UserID )
	if errors.Is( err , db.ErrNotFound ) {
		clear , err = true , nil
		return
	}
	if err != nil { return }
	clear = user.Disabled()
	return
}
