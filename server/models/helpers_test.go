package models

import (
	os "os"
	strings "strings"
	filepath "path/filepath"
	testing "testing"

	db "github.com/8529398670/MastersClosetTracker/server/db"
	encryption "github.com/8529398670/MastersClosetTracker/server/encryption"
)

// TestMain: see the same function in server/routes/fixture_test.go.
func TestMain( m *testing.M ) {
	encryption.UseCheapBcryptForTests()
	os.Exit( m.Run() )
}

// testStore opens a throwaway database with control.db's scope.
func testStore( t *testing.T ) ( store *db.Store ) {
	t.Helper()
	store , err := db.OpenPath( filepath.Join( t.TempDir() , "test.db" ) , strings.Repeat( "ab" , 32 ) , false )
	if err != nil { t.Fatal( err ) }
	store.SetScope( "c" )
	t.Cleanup( func() { store.Close() } )
	return
}
