package main

import (
	context "context"
	sha256 "crypto/sha256"
	hex "encoding/hex"
	json "encoding/json"
	http "net/http"
	httptest "net/http/httptest"
	os "os"
	filepath "path/filepath"
	testing "testing"
)

// A newer build is put in place only when it is the one the closet lists.
func TestUpdateTakesOnlyTheListedBuild( t *testing.T ) {
	if osKey() == "" { t.Skip( "no build for this kind of computer" ) }
	newer := []byte( "the newer program" )
	sum := sha256.Sum256( newer )
	listed := hex.EncodeToString( sum[ : ] )
	sent := newer
	closet := httptest.NewServer( http.HandlerFunc( func( w http.ResponseWriter , r *http.Request ) {
		switch r.URL.Path {
		case "/api/client/version": _ = json.NewEncoder( w ).Encode( map[string]any{ "version": "2" , "files": map[string]string{ osKey(): listed } } )
		case "/api/client/binary":
			if cookie , err := r.Cookie( "session" ); err != nil || cookie.Value != "signed-in" { w.WriteHeader( http.StatusUnauthorized ); return }
			_ , _ = w.Write( sent )
		}
	} ) )
	defer closet.Close()
	was := version
	defer func() { version = was }()

	folder := t.TempDir()
	running , err := os.Executable()
	if err != nil { t.Fatal( err ) }
	// The installed copy is this program.
	if err = os.Symlink( running , program( folder ) ); err != nil { t.Skip( err ) }
	jar := openSession( folder )
	jar.kept[ "session" ] = keptCookie{ Value: "signed-in" }
	made := &helper{ folder: folder , closet: closet.URL }
	ctx := context.Background()

	version = "1"
	// The installed copy is the listed one: nothing to take.
	mine , _ := os.ReadFile( running )
	same := sha256.Sum256( mine )
	listed = hex.EncodeToString( same[ : ] )
	if updated , err := made.update( ctx , closet.Client() , jar ); updated || err != nil { t.Errorf( "the same build was taken again: %v" , err ) }
	listed = hex.EncodeToString( sum[ : ] )
	sent = []byte( "something else" )
	if updated , err := made.update( ctx , closet.Client() , jar ); updated || err == nil { t.Error( "a build that is not the listed one was taken" ) }
	if target , _ := os.Readlink( program( folder ) ); target != running { t.Error( "the installed copy changed" ) }
	sent = newer
	if updated , err := made.update( ctx , closet.Client() , jar ); !updated || err != nil { t.Fatalf( "not updated: %v" , err ) }
	if content , _ := os.ReadFile( program( folder ) ); string( content ) != string( newer ) { t.Error( "the newer build is not in place" ) }
	if _ , err := os.Stat( filepath.Join( folder , "closet.new" ) ); err == nil { t.Error( "closet.new was left" ) }
}
