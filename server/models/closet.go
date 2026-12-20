package models

import (
	errors "errors"
	time "time"

	db "github.com/8529398670/MastersClosetTracker/server/db"
	encryption "github.com/8529398670/MastersClosetTracker/server/encryption"
)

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
