package routes

import (
	sha512 "crypto/sha512"
	hex "encoding/hex"
	io "io"
	http "net/http"
	os "os"
	filepath "path/filepath"
	testing "testing"
	time "time"

	fiber "github.com/gofiber/fiber/v3"
)

// clientFixture is a server with a clients folder holding a program for every
// kind of computer except the ones left out.
func clientFixture( t *testing.T , missing ...string ) ( fixture *authFixture ) {
	t.Helper()
	fixture = newAuthFixture( t )
	dir := t.TempDir()
	for _ , kind := range clientOSes {
		skip := false
		for _ , name := range missing { if name == kind.Key { skip = true } }
		if skip { continue }
		if err := os.WriteFile( filepath.Join( dir , kind.File ) , []byte( "program for " + kind.Key ) , 0755 ); err != nil { t.Fatal( err ) }
	}
	fixture.handlers.ClientsDir = dir
	return
}

// raw is a GET answered as bytes.
func ( client *browser ) raw( t *testing.T , method string , path string ) ( response *http.Response , body []byte ) {
	t.Helper()
	request , _ := http.NewRequest( method , path , nil )
	if client.cookie != "" { request.Header.Set( "Cookie" , client.cookie ) }
	response , err := client.fixture.app.Test( request , fiber.TestConfig{ Timeout: 10 * time.Second } )
	if err != nil { t.Fatal( err ) }
	body , _ = io.ReadAll( response.Body )
	return
}

func TestTheClientVersionAndBinary( t *testing.T ) {
	fixture := clientFixture( t , "macos-intel" )
	status , reply := fixture.browser().do( t , http.MethodGet , "/api/client/version" , nil )
	if status != fiber.StatusOK || reply[ "version" ] != "test" { t.Fatalf( "%d %v" , status , reply ) }
	files := reply[ "files" ].( map[string]any )
	sum := sha512.Sum512( []byte( "program for windows" ) )
	if len( files ) != 3 || files[ "windows" ] != hex.EncodeToString( sum[ : ] ) || files[ "macos-intel" ] != nil { t.Fatalf( "%v" , files ) }

	// A changed file is hashed again.
	path := filepath.Join( fixture.handlers.ClientsDir , "closet-windows-amd64.exe" )
	os.WriteFile( path , []byte( "a newer program" ) , 0755 )
	os.Chtimes( path , time.Now().Add( time.Hour ) , time.Now().Add( time.Hour ) )
	_ , reply = fixture.browser().do( t , http.MethodGet , "/api/client/version" , nil )
	sum = sha512.Sum512( []byte( "a newer program" ) )
	if reply[ "files" ].( map[string]any )[ "windows" ] != hex.EncodeToString( sum[ : ] ) { t.Fatalf( "stale hash: %v" , reply )}
}

// The command on Account fetches the program from a terminal, signed in to
// nothing.
func TestTheClientProgramNeedsNoSignIn( t *testing.T ) {
	fixture := clientFixture( t , "macos-intel" )
	terminal := fixture.browser()
	response , body := terminal.raw( t , http.MethodGet , "/api/client/binary?os=macos-arm64" )
	if response.StatusCode != fiber.StatusOK || response.Header.Get( "Content-Type" ) != "application/octet-stream" || string( body ) != "program for macos-arm64" { t.Fatalf( "%d %q" , response.StatusCode , body ) }
	if response , _ = terminal.raw( t , http.MethodGet , "/api/client/binary?os=beos" ); response.StatusCode != fiber.StatusBadRequest { t.Fatalf( "unknown os: %d" , response.StatusCode ) }
	if response , _ = terminal.raw( t , http.MethodGet , "/api/client/binary?os=macos-intel" ); response.StatusCode != fiber.StatusServiceUnavailable { t.Fatalf( "missing program: %d" , response.StatusCode ) }
}
