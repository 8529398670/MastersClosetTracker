package main

import (
	context "context"
	sha512 "crypto/sha512"
	hex "encoding/hex"
	json "encoding/json"
	io "io"
	http "net/http"
	httptest "net/http/httptest"
	os "os"
	filepath "path/filepath"
	strings "strings"
	testing "testing"
)

// A newer build is put in place only when it is the one the closet lists.
func TestUpdateTakesOnlyTheListedBuild( t *testing.T ) {
	if osKey() == "" { t.Skip( "no build for this kind of computer" ) }
	newer := []byte( "the newer program" )
	sum := sha512.Sum512( newer )
	listed := hex.EncodeToString( sum[ : ] )
	sent := newer
	closet := httptest.NewServer( http.HandlerFunc( func( w http.ResponseWriter , r *http.Request ) {
		// The closet answers only this helper's token.
		if r.Header.Get( tokenHeader ) != "the helper token" {
			w.WriteHeader( http.StatusUnauthorized )
			return
		}
		switch r.URL.Path {
		case "/api/client/version": _ = json.NewEncoder( w ).Encode( map[string]any{ "version": "2" , "files": map[string]string{ osKey(): listed } } )
		case "/api/client/binary":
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
	made := &helper{ folder: folder , closet: closet.URL , settings: settings{ Token: "the helper token" } }
	ctx := context.Background()

	version = "1"
	// The installed copy is the listed one: nothing to take.
	mine , _ := os.ReadFile( running )
	same := sha512.Sum512( mine )
	listed = hex.EncodeToString( same[ : ] )
	if updated , err := made.update( ctx , closet.Client() ); updated || err != nil { t.Errorf( "the same build was taken again: %v" , err ) }
	listed = hex.EncodeToString( sum[ : ] )
	sent = []byte( "something else" )
	if updated , err := made.update( ctx , closet.Client() ); updated || err == nil { t.Error( "a build that is not the listed one was taken" ) }
	if target , _ := os.Readlink( program( folder ) ); target != running { t.Error( "the installed copy changed" ) }
	sent = newer
	if updated , err := made.update( ctx , closet.Client() ); !updated || err != nil { t.Fatalf( "not updated: %v" , err ) }
	if content , _ := os.ReadFile( program( folder ) ); string( content ) != string( newer ) { t.Error( "the newer build is not in place" ) }
	if _ , err := os.Stat( filepath.Join( folder , "closet.new" ) ); err == nil { t.Error( "closet.new was left" ) }
}

// A helper without a token that works is refused, and says to install again.
func TestUpdateNeedsTheHelpersToken( t *testing.T ) {
	closet := httptest.NewServer( http.HandlerFunc( func( w http.ResponseWriter , r *http.Request ) {
		if r.Header.Get( tokenHeader ) != "the helper token" { w.WriteHeader( http.StatusUnauthorized ) }
	} ) )
	defer closet.Close()
	made := &helper{ closet: closet.URL , settings: settings{ Token: "revoked" } }
	err := made.fetch( context.Background() , closet.Client() , "/api/client/version" , func( io.Reader ) error { return nil } )
	if err == nil || strings.Contains( err.Error() , "install it again" ) == false { t.Fatalf( "%v" , err ) }
}

// Install spends the install token on the helper's own, and gives up the
// token of the copy it replaces.
func TestRegisterSpendsTheInstallToken( t *testing.T ) {
	var got map[string]string
	closet := httptest.NewServer( http.HandlerFunc( func( w http.ResponseWriter , r *http.Request ) {
		if r.Method != http.MethodPost || r.URL.Path != "/api/client/register" || r.Header.Get( tokenHeader ) != "install" {
			w.WriteHeader( http.StatusUnauthorized )
			return
		}
		_ = json.NewDecoder( r.Body ).Decode( &got )
		_ = json.NewEncoder( w ).Encode( map[string]string{ "token": "the helper token" } )
	} ) )
	defer closet.Close()
	token , err := register( closet.URL , "install" , "old" )
	if err != nil || token != "the helper token" || got[ "replaces" ] != "old" { t.Fatalf( "%q %v %v" , token , err , got ) }
	if _ , err = register( closet.URL , "spent" , "" ); err == nil || strings.Contains( err.Error() , "15 minutes" ) == false { t.Fatalf( "%v" , err ) }
}
