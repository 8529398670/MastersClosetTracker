package db

import (
	bytes "bytes"
	os "os"
	filepath "path/filepath"
	strings "strings"
	testing "testing"

	encryption "github.com/8529398670/MastersClosetTracker/server/encryption"
)

// TestSnapshotLeavesOutWhatWasDeleted: a copy has every record and goes on
// counting where the original does, and nothing from pages no longer used.
func TestSnapshotLeavesOutWhatWasDeleted( t *testing.T ) {
	cfg := sealingConfig( t )
	cfg.EncryptAtRest = false
	store , err := openConfig( cfg )
	if err != nil { t.Fatal( err ) }
	defer store.Close()
	gone := strings.Repeat( "deleted" , 2000 )
	if err = store.Put( BucketUsers , encryption.Uint64ToBytes( 1 ) , sealedName{ Name: gone } ); err != nil { t.Fatal( err ) }
	if err = store.Put( BucketUsers , encryption.Uint64ToBytes( 2 ) , sealedName{ Name: "kept" } ); err != nil { t.Fatal( err ) }
	first , err := store.NextSequence( BucketUsers )
	if err != nil { t.Fatal( err ) }
	if err = store.Delete( BucketUsers , encryption.Uint64ToBytes( 1 ) ); err != nil { t.Fatal( err ) }

	path := filepath.Join( t.TempDir() , "copy.db" )
	if err = os.WriteFile( path , []byte( "an older file" ) , 0o600 ); err != nil { t.Fatal( err ) }
	if err = store.Snapshot( path ); err != nil { t.Fatal( err ) }
	raw , err := os.ReadFile( path )
	if err != nil { t.Fatal( err ) }
	if bytes.Contains( raw , []byte( "deleteddeleted" ) ) { t.Error( "the copy has a deleted record" ) }

	cfg.DatabasePath = path
	copied , err := openConfig( cfg )
	if err != nil { t.Fatal( err ) }
	defer copied.Close()
	read := sealedName{}
	if err = copied.Get( BucketUsers , encryption.Uint64ToBytes( 2 ) , &read ); err != nil || read.Name != "kept" { t.Errorf( "%+v %v" , read , err ) }
	if next , _ := copied.NextSequence( BucketUsers ); next != first + 1 { t.Errorf( "sequence %d after %d" , next , first ) }
}
