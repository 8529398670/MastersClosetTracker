package routes

import (
	bytes "bytes"
	zip "archive/zip"
	sha256 "crypto/sha256"
	hex "encoding/hex"
	json "encoding/json"
	io "io"
	http "net/http"
	os "os"
	filepath "path/filepath"
	strings "strings"
	testing "testing"
	time "time"

	fiber "github.com/gofiber/fiber/v3"
)

// clientFixture is a server with a clients folder holding a program for every
// kind of computer except the ones left out.
func clientFixture( t *testing.T , missing ...string ) ( fixture *authFixture ) {
	t.Helper()
	fixture = newAuthFixture( t )
	fixture.cfg.URL = "https://closet.example.org"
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

func unzip( t *testing.T , body []byte ) ( files map[string]*zip.File , content map[string][]byte ) {
	t.Helper()
	reader , err := zip.NewReader( bytes.NewReader( body ) , int64( len( body ) ) )
	if err != nil { t.Fatal( err ) }
	files , content = map[string]*zip.File{} , map[string][]byte{}
	for _ , file := range reader.File {
		opened , _ := file.Open()
		content[ file.Name ] , _ = io.ReadAll( opened )
		opened.Close()
		files[ file.Name ] = file
	}
	return
}

func TestTheClientDownloadPerComputer( t *testing.T ) {
	cases := []struct{ key , label , program , installer string; windows bool }{
		{ "windows" , "Windows" , "closet.exe" , "Install Masters Closet.bat" , true },
		{ "macos-arm64" , "Mac, Apple chip" , "closet" , "Install Masters Closet.command" , false },
		{ "macos-intel" , "Mac, Intel chip" , "closet" , "Install Masters Closet.command" , false },
		{ "linux" , "Linux" , "closet" , "install.sh" , false },
	}
	fixture := clientFixture( t )
	alice := fixture.signIn( t , fixture.alice.ID )
	for _ , test := range cases {
		response , body := alice.raw( t , http.MethodGet , "/api/client/download?os=" + test.key )
		if response.StatusCode != fiber.StatusOK { t.Fatalf( "%s: %d %s" , test.key , response.StatusCode , body ) }
		if response.Header.Get( "Content-Type" ) != "application/zip" { t.Fatalf( "%s: type %q" , test.key , response.Header.Get( "Content-Type" ) ) }
		if disposition := response.Header.Get( "Content-Disposition" ); disposition != `attachment; filename="Masters Closet (` + test.label + `).zip"` { t.Fatalf( "%s: %q" , test.key , disposition ) }
		files , content := unzip( t , body )
		if len( files ) != 3 { t.Fatalf( "%s: %d files" , test.key , len( files ) ) }
		program := files[ "Masters Closet/" + test.program ]
		if program == nil || string( content[ program.Name ] ) != "program for " + test.key || program.Mode().Perm() != 0755 { t.Fatalf( "%s: program %+v" , test.key , program ) }
		installer := files[ "Masters Closet/" + test.installer ]
		if installer == nil { t.Fatalf( "%s: no installer" , test.key ) }
		script := string( content[ installer.Name ] )
		if strings.Contains( script , "The Masters Closet client is installed and running." ) == false { t.Fatalf( "%s: %q" , test.key , script ) }
		if test.windows {
			if strings.Contains( script , "closet.exe install\r\n" ) == false || strings.Contains( script , "MastersCloset\\client.log" ) == false || strings.Contains( strings.ReplaceAll( script , "\r\n" , "" ) , "\n" ) { t.Fatalf( "windows script: %q" , script ) }
		} else {
			if installer.Mode().Perm() != 0755 || strings.Contains( script , "./closet install;" ) == false || strings.Contains( script , "\r" ) { t.Fatalf( "%s: script %q mode %v" , test.key , script , installer.Mode() ) }
		}
		settings := map[string]string{}
		if err := json.Unmarshal( content[ "Masters Closet/client.json" ] , &settings ); err != nil { t.Fatal( err ) }
		if settings[ "closet" ] != "https://closet.example.org" || settings[ "enroll" ] == "" || len( settings ) != 2 { t.Fatalf( "%s: %v" , test.key , settings )}
	}
}

func TestTheDownloadsTokenEnrollsOnce( t *testing.T ) {
	fixture := clientFixture( t )
	alice := fixture.signIn( t , fixture.alice.ID )
	_ , body := alice.raw( t , http.MethodGet , "/api/client/download?os=linux" )
	_ , content := unzip( t , body )
	settings := map[string]string{}
	json.Unmarshal( content[ "Masters Closet/client.json" ] , &settings )

	program := fixture.browser()
	status , reply := program.post( t , "/api/client/enroll" , fiber.Map{ "token": settings[ "enroll" ] , "name": "Front desk" } )
	if status != fiber.StatusOK || reply[ "ok" ] != true { t.Fatalf( "%d %v" , status , reply ) }
	if program.cookie == "" || strings.HasPrefix( program.cookie , "session=" ) == false { t.Fatalf( "cookie %q" , program.cookie ) }
	if status , me := program.do( t , http.MethodGet , "/api/me" , nil ); status != fiber.StatusOK || me[ "display_name" ] != "Alice" { t.Fatalf( "the program is not signed in as Alice: %d %v" , status , me ) }
	_ , sessions := program.do( t , http.MethodGet , "/api/account/sessions" , nil )
	found := false
	for _ , item := range sessions[ "sessions" ].( []any ) {
		if item.( map[string]any )[ "label" ] == "Laptop client (Front desk)" { found = true }
	}
	if found == false { t.Fatalf( "no labelled session: %v" , sessions )}

	// Once only, and the same refusal as a token that never existed.
	status , reply = fixture.browser().post( t , "/api/client/enroll" , fiber.Map{ "token": settings[ "enroll" ] , "name": "Again" } )
	if status != fiber.StatusForbidden || reply[ "error" ] != "client_enroll_invalid" { t.Fatalf( "%d %v" , status , reply ) }
	status , reply2 := fixture.browser().post( t , "/api/client/enroll" , fiber.Map{ "token": "nope.nope" } )
	if status != fiber.StatusForbidden || reply2[ "error" ] != "client_enroll_invalid" { t.Fatalf( "%d %v" , status , reply2 ) }
	if status , _ = fixture.browser().post( t , "/api/client/enroll" , fiber.Map{} ); status != fiber.StatusForbidden { t.Fatalf( "no token: %d" , status ) }
}

func TestADownloadNeedsASession( t *testing.T ) {
	fixture := clientFixture( t )
	if response , _ := fixture.browser().raw( t , http.MethodGet , "/api/client/download?os=linux" ); response.StatusCode != fiber.StatusUnauthorized { t.Fatalf( "signed out: %d" , response.StatusCode ) }
	if response , _ := fixture.browser().raw( t , http.MethodGet , "/api/client/binary?os=linux" ); response.StatusCode != fiber.StatusUnauthorized { t.Fatalf( "binary signed out: %d" , response.StatusCode ) }
}

func TestTheClientDownloadRefusals( t *testing.T ) {
	fixture := clientFixture( t , "linux" )
	alice := fixture.signIn( t , fixture.alice.ID )
	response , body := alice.raw( t , http.MethodGet , "/api/client/download?os=beos" )
	if response.StatusCode != fiber.StatusBadRequest || strings.Contains( string( body ) , "client_os_unknown" ) == false { t.Fatalf( "%d %s" , response.StatusCode , body ) }
	response , body = alice.raw( t , http.MethodGet , "/api/client/download?os=linux" )
	if response.StatusCode != fiber.StatusServiceUnavailable || strings.Contains( string( body ) , "client_missing" ) == false { t.Fatalf( "%d %s" , response.StatusCode , body ) }
	// A download that could not be made leaves no token behind.
	if _ , list := alice.do( t , http.MethodGet , "/api/client/enrollments" , nil ); len( list[ "enrollments" ].( []any ) ) != 0 { t.Fatalf( "%v" , list ) }
	if response , _ = alice.raw( t , http.MethodGet , "/api/client/binary?os=linux" ); response.StatusCode != fiber.StatusServiceUnavailable { t.Fatalf( "binary: %d" , response.StatusCode ) }
}

func TestTheClientVersionAndBinary( t *testing.T ) {
	fixture := clientFixture( t , "macos-intel" )
	status , reply := fixture.browser().do( t , http.MethodGet , "/api/client/version" , nil )
	if status != fiber.StatusOK || reply[ "version" ] != "test" { t.Fatalf( "%d %v" , status , reply ) }
	files := reply[ "files" ].( map[string]any )
	sum := sha256.Sum256( []byte( "program for windows" ) )
	if len( files ) != 3 || files[ "windows" ] != hex.EncodeToString( sum[ : ] ) || files[ "macos-intel" ] != nil { t.Fatalf( "%v" , files ) }

	// A changed file is hashed again.
	path := filepath.Join( fixture.handlers.ClientsDir , "closet-windows-amd64.exe" )
	os.WriteFile( path , []byte( "a newer program" ) , 0755 )
	os.Chtimes( path , time.Now().Add( time.Hour ) , time.Now().Add( time.Hour ) )
	_ , reply = fixture.browser().do( t , http.MethodGet , "/api/client/version" , nil )
	sum = sha256.Sum256( []byte( "a newer program" ) )
	if reply[ "files" ].( map[string]any )[ "windows" ] != hex.EncodeToString( sum[ : ] ) { t.Fatalf( "stale hash: %v" , reply )}

	alice := fixture.signIn( t , fixture.alice.ID )
	response , body := alice.raw( t , http.MethodGet , "/api/client/binary?os=macos-arm64" )
	if response.StatusCode != fiber.StatusOK || response.Header.Get( "Content-Type" ) != "application/octet-stream" || string( body ) != "program for macos-arm64" { t.Fatalf( "%d %q" , response.StatusCode , body ) }
	if response , _ = alice.raw( t , http.MethodGet , "/api/client/binary?os=beos" ); response.StatusCode != fiber.StatusBadRequest { t.Fatalf( "unknown os: %d" , response.StatusCode ) }
}

func TestListingAndRevokingEnrollments( t *testing.T ) {
	fixture := clientFixture( t )
	alice := fixture.signIn( t , fixture.alice.ID )
	owner := fixture.signIn( t , fixture.owner.ID )
	_ , body := alice.raw( t , http.MethodGet , "/api/client/download?os=windows" )
	_ , content := unzip( t , body )
	settings := map[string]string{}
	json.Unmarshal( content[ "Masters Closet/client.json" ] , &settings )
	alice.raw( t , http.MethodGet , "/api/client/download?os=linux" )

	_ , list := alice.do( t , http.MethodGet , "/api/client/enrollments" , nil )
	rows := list[ "enrollments" ].( []any )
	if len( rows ) != 2 { t.Fatalf( "%v" , list ) }
	first := rows[ 0 ].( map[string]any )
	for _ , name := range []string{ "id" , "os" , "created_at" , "expires_at" } {
		if first[ name ] == nil { t.Fatalf( "no %s: %v" , name , first ) }
	}
	if _ , theirs := owner.do( t , http.MethodGet , "/api/client/enrollments" , nil ); len( theirs[ "enrollments" ].( []any ) ) != 0 { t.Fatalf( "someone else's downloads: %v" , theirs ) }

	var windows string
	for _ , row := range rows { if row.( map[string]any )[ "os" ] == "windows" { windows = row.( map[string]any )[ "id" ].( string ) } }
	path := "/api/client/enrollments/" + windows
	if status , _ := owner.do( t , http.MethodDelete , path , fiber.Map{ "csrf_token": owner.csrf( t ) } ); status != fiber.StatusNotFound { t.Fatalf( "someone else's revoke: %d" , status ) }
	if status , _ := alice.do( t , http.MethodDelete , path , fiber.Map{} ); status != fiber.StatusForbidden { t.Fatalf( "no csrf token: %d" , status ) }
	if status , reply := alice.do( t , http.MethodDelete , path , fiber.Map{ "csrf_token": alice.csrf( t ) } ); status != fiber.StatusOK || reply[ "ok" ] != true { t.Fatalf( "%d %v" , status , reply ) }
	if status , _ := alice.do( t , http.MethodDelete , path , fiber.Map{ "csrf_token": alice.csrf( t ) } ); status != fiber.StatusNotFound { t.Fatalf( "twice: %d" , status ) }
	if status , _ := fixture.browser().post( t , "/api/client/enroll" , fiber.Map{ "token": settings[ "enroll" ] } ); status != fiber.StatusForbidden { t.Fatalf( "a revoked token enrolled: %d" , status ) }
	if _ , list = alice.do( t , http.MethodGet , "/api/client/enrollments" , nil ); len( list[ "enrollments" ].( []any ) ) != 1 { t.Fatalf( "%v" , list ) }
}

func TestAnAPIKeyCannotDownloadTheClient( t *testing.T ) {
	fixture := clientFixture( t )
	owner := fixture.signIn( t , fixture.owner.ID )
	_ , made := send( t , owner , "/api/keys" , fiber.Map{ "name": "script" } )
	key , _ := made[ "credential" ].( string )
	if key == "" { t.Skipf( "no key from /api/keys: %v" , made ) }
	if status , _ := fixture.withKey( t , key , http.MethodGet , "/api/client/download?os=linux" , nil ); status != fiber.StatusForbidden { t.Fatalf( "a key downloaded: %d" , status ) }
}
