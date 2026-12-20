package db

import (
	filepath "path/filepath"
	strings "strings"
	testing "testing"

	bolt "go.etcd.io/bbolt"

	config "github.com/8529398670/MastersClosetTracker/server/config"
	encryption "github.com/8529398670/MastersClosetTracker/server/encryption"
)

// Kept apart from migrate_test.go: an app scaffolded without most tests keeps
// this file and not that one.
type sealedName struct {
	Name string `json:"name"`
}

func sealingConfig( t *testing.T ) ( cfg *config.Config ) {
	t.Helper()
	cfg = &config.Config{
		DatabasePath:  filepath.Join( t.TempDir() , "app.db" ),
		SecretKey:     encryption.GenerateKeyHex(),
		EncryptAtRest: true,
	}
	return
}

func openConfig( cfg *config.Config ) ( store *Store , err error ) {
	store , err = OpenPath( cfg.DatabasePath , cfg.SecretKey , cfg.EncryptAtRest )
	return
}

// S12: every value is sealed to its bucket and key. Someone who can write
// app.db but has no secret.key copies the owner's users record over another
// account's: that account must not read back as the owner.
func TestARecordMovedToAnotherPlaceDoesNotOpen( t *testing.T ) {
	store , err := openConfig( sealingConfig( t ) )
	if err != nil { t.Fatal( err ) }
	defer store.Close()
	owner , other := encryption.Uint64ToBytes( 1 ) , encryption.Uint64ToBytes( 2 )
	if err = store.Put( BucketUsers , owner , sealedName{ Name: "owner" } ) ; err != nil { t.Fatal( err ) }
	if err = store.Put( BucketUsers , other , sealedName{ Name: "other" } ) ; err != nil { t.Fatal( err ) }

	err = store.Update( func( tx *bolt.Tx ) ( tx_err error ) {
		sealed := append( []byte( nil ) , tx.Bucket( []byte( BucketUsers ) ).Get( owner )... )
		if tx_err = tx.Bucket( []byte( BucketUsers ) ).Put( other , sealed ); tx_err != nil { return }
		tx_err = tx.Bucket( []byte( BucketSessions ) ).Put( owner , sealed )
		return
	} )
	if err != nil { t.Fatal( err ) }
	read := sealedName{}
	if err = store.Get( BucketUsers , other , &read ); err == nil { t.Fatalf( "a copied record opened as %q" , read.Name ) }
	if err = store.Get( BucketSessions , owner , &read ); err == nil { t.Fatalf( "a record moved to another bucket opened as %q" , read.Name ) }
	if err = store.Get( BucketUsers , owner , &read ); err != nil || read.Name != "owner" { t.Fatalf( "the record in its place: %v %q" , err , read.Name ) }
}

// A sealed record read by a server with server.encrypt_at_rest off is not JSON,
// and the error says what probably happened rather than quoting the parser.
func TestAnUnreadableRecordNamesEncryptAtRest( t *testing.T ) {
	cfg := sealingConfig( t )
	store , err := openConfig( cfg )
	if err != nil { t.Fatal( err ) }
	if err = store.Put( BucketUsers , encryption.Uint64ToBytes( 1 ) , sealedName{ Name: "owner" } ); err != nil { t.Fatal( err ) }
	store.Close()
	cfg.EncryptAtRest = false
	store , err = openConfig( cfg )
	if err != nil { t.Fatal( err ) }
	defer store.Close()
	read := sealedName{}
	err = store.Get( BucketUsers , encryption.Uint64ToBytes( 1 ) , &read )
	if err == nil || strings.Contains( err.Error() , "server.encrypt_at_rest" ) == false { t.Fatalf( "%v" , err ) }
}
