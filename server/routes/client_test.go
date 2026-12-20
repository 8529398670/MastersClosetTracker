package routes

import (
	sha256 "crypto/sha256"
	hex "encoding/hex"
	io "io"
	http "net/http"
	os "os"
	filepath "path/filepath"
	strings "strings"
	testing "testing"
	time "time"

	fiber "github.com/gofiber/fiber/v3"

	clientstamp "github.com/8529398670/MastersClosetTracker/server/clientstamp"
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

// setUp makes a laptop's link as client, and fetches the program from it as
// a terminal would: no cookie. Answers the PIN and what was written into the
// program.
func setUp( t *testing.T , fixture *authFixture , client *browser , kind string ) ( pin string , stamp clientstamp.Stamp ) {
	t.Helper()
	status , reply := send( t , client , "/api/client/link" , fiber.Map{ "os": kind } )
	if status != fiber.StatusOK { t.Fatalf( "link %s: %d %v" , kind , status , reply ) }
	link , _ := reply[ "url" ].( string )
	pin , _ = reply[ "pin" ].( string )
	if strings.HasPrefix( link , "https://closet.example.org/api/client/get/" ) == false || len( pin ) != 4 || reply[ "os" ] != kind { t.Fatalf( "%v" , reply ) }
	response , body := fixture.browser().raw( t , http.MethodGet , strings.TrimPrefix( link , "https://closet.example.org" ) )
	if response.StatusCode != fiber.StatusOK || response.Header.Get( "Content-Type" ) != "application/octet-stream" { t.Fatalf( "fetch %s: %d %s" , kind , response.StatusCode , body ) }
	program , stamp , found := clientstamp.Split( body )
	if found == false || string( program ) != "program for " + kind { t.Fatalf( "%s: not stamped: %q" , kind , body ) }
	// Once only.
	if again , _ := fixture.browser().raw( t , http.MethodGet , strings.TrimPrefix( link , "https://closet.example.org" ) ); again.StatusCode != fiber.StatusForbidden { t.Fatalf( "fetched twice: %d" , again.StatusCode ) }
	return
}

func TestTheClientIsStampedPerComputer( t *testing.T ) {
	fixture := clientFixture( t )
	alice := fixture.signIn( t , fixture.alice.ID )
	for _ , kind := range []string{ "windows" , "macos-arm64" , "macos-intel" , "linux" } {
		_ , stamp := setUp( t , fixture , alice , kind )
		if stamp.Closet != "https://closet.example.org" || stamp.Enroll == "" { t.Fatalf( "%s: %+v" , kind , stamp ) }
	}
}

func TestTheTokenNeedsThePinAndWorksOnce( t *testing.T ) {
	fixture := clientFixture( t )
	alice := fixture.signIn( t , fixture.alice.ID )
	pin , stamp := setUp( t , fixture , alice , "linux" )
	wrong := "0000"
	if pin == wrong { wrong = "1111" }

	// No PIN, or a wrong one, signs nothing in and says how many tries are left.
	status , reply := fixture.browser().post( t , "/api/client/enroll" , fiber.Map{ "token": stamp.Enroll , "name": "Front desk" } )
	if status != fiber.StatusForbidden || reply[ "tries_left" ] != float64( 4 ) { t.Fatalf( "no PIN: %d %v" , status , reply ) }
	status , reply = fixture.browser().post( t , "/api/client/enroll" , fiber.Map{ "token": stamp.Enroll , "pin": wrong } )
	if status != fiber.StatusForbidden || reply[ "tries_left" ] != float64( 3 ) { t.Fatalf( "wrong PIN: %d %v" , status , reply ) }

	program := fixture.browser()
	status , reply = program.post( t , "/api/client/enroll" , fiber.Map{ "token": stamp.Enroll , "pin": pin , "name": "Front desk" } )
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
	status , reply = fixture.browser().post( t , "/api/client/enroll" , fiber.Map{ "token": stamp.Enroll , "pin": pin , "name": "Again" } )
	if status != fiber.StatusForbidden || reply[ "tries_left" ] != nil { t.Fatalf( "%d %v" , status , reply ) }
	status , reply2 := fixture.browser().post( t , "/api/client/enroll" , fiber.Map{ "token": "nope.nope" , "pin": pin } )
	if status != fiber.StatusForbidden || reply2[ "error" ] != reply[ "error" ] { t.Fatalf( "%d %v" , status , reply2 ) }
	if status , _ = fixture.browser().post( t , "/api/client/enroll" , fiber.Map{} ); status != fiber.StatusForbidden { t.Fatalf( "no token: %d" , status ) }
}

func TestFiveWrongPinsSpendTheToken( t *testing.T ) {
	fixture := clientFixture( t )
	alice := fixture.signIn( t , fixture.alice.ID )
	pin , stamp := setUp( t , fixture , alice , "windows" )
	wrong := "0000"
	if pin == wrong { wrong = "1111" }
	for left := 4 ; left >= 1 ; left-- {
		if _ , reply := fixture.browser().post( t , "/api/client/enroll" , fiber.Map{ "token": stamp.Enroll , "pin": wrong } ); reply[ "tries_left" ] != float64( left ) { t.Fatalf( "%d left: %v" , left , reply ) }
	}
	if status , reply := fixture.browser().post( t , "/api/client/enroll" , fiber.Map{ "token": stamp.Enroll , "pin": wrong } ); status != fiber.StatusForbidden || reply[ "tries_left" ] != nil { t.Fatalf( "the last try: %d %v" , status , reply ) }
	if status , _ := fixture.browser().post( t , "/api/client/enroll" , fiber.Map{ "token": stamp.Enroll , "pin": pin } ); status != fiber.StatusForbidden { t.Fatalf( "the right PIN after the tries ran out: %d" , status ) }
	if _ , list := alice.do( t , http.MethodGet , "/api/client/enrollments" , nil ); len( list[ "enrollments" ].( []any ) ) != 0 { t.Fatalf( "a spent one is listed: %v" , list ) }
}

func TestSettingUpNeedsASession( t *testing.T ) {
	fixture := clientFixture( t )
	if status , _ := fixture.browser().post( t , "/api/client/link" , fiber.Map{ "os": "linux" } ); status != fiber.StatusUnauthorized { t.Fatalf( "signed out: %d" , status ) }
	if response , _ := fixture.browser().raw( t , http.MethodGet , "/api/client/binary?os=linux" ); response.StatusCode != fiber.StatusUnauthorized { t.Fatalf( "binary signed out: %d" , response.StatusCode ) }
	if response , _ := fixture.browser().raw( t , http.MethodGet , "/api/client/get/nope.nope" ); response.StatusCode != fiber.StatusForbidden { t.Fatalf( "a made-up link: %d" , response.StatusCode ) }
}

func TestTheClientLinkRefusals( t *testing.T ) {
	fixture := clientFixture( t , "linux" )
	alice := fixture.signIn( t , fixture.alice.ID )
	status , reply := send( t , alice , "/api/client/link" , fiber.Map{ "os": "beos" } )
	if status != fiber.StatusBadRequest { t.Fatalf( "%d %v" , status , reply ) }
	status , reply = send( t , alice , "/api/client/link" , fiber.Map{ "os": "linux" } )
	if status != fiber.StatusServiceUnavailable { t.Fatalf( "%d %v" , status , reply ) }
	// A link that could not be made leaves nothing behind.
	if _ , list := alice.do( t , http.MethodGet , "/api/client/enrollments" , nil ); len( list[ "enrollments" ].( []any ) ) != 0 { t.Fatalf( "%v" , list ) }
	if response , _ := alice.raw( t , http.MethodGet , "/api/client/binary?os=linux" ); response.StatusCode != fiber.StatusServiceUnavailable { t.Fatalf( "binary: %d" , response.StatusCode ) }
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
	pin , stamp := setUp( t , fixture , alice , "windows" )
	send( t , alice , "/api/client/link" , fiber.Map{ "os": "linux" } )

	_ , list := alice.do( t , http.MethodGet , "/api/client/enrollments" , nil )
	rows := list[ "enrollments" ].( []any )
	if len( rows ) != 2 { t.Fatalf( "%v" , list ) }
	first := rows[ 0 ].( map[string]any )
	for _ , name := range []string{ "id" , "os" , "fetched" , "created_at" , "expires_at" } {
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
	if status , _ := fixture.browser().post( t , "/api/client/enroll" , fiber.Map{ "token": stamp.Enroll , "pin": pin } ); status != fiber.StatusForbidden { t.Fatalf( "a revoked token enrolled: %d" , status ) }
	if _ , list = alice.do( t , http.MethodGet , "/api/client/enrollments" , nil ); len( list[ "enrollments" ].( []any ) ) != 1 { t.Fatalf( "%v" , list ) }
}

func TestAnAPIKeyCannotSetUpALaptop( t *testing.T ) {
	fixture := clientFixture( t )
	owner := fixture.signIn( t , fixture.owner.ID )
	_ , made := send( t , owner , "/api/keys" , fiber.Map{ "name": "script" } )
	key , _ := made[ "credential" ].( string )
	if key == "" { t.Skipf( "no key from /api/keys: %v" , made ) }
	if status , _ := fixture.withKey( t , key , http.MethodPost , "/api/client/link" , fiber.Map{ "os": "linux" } ); status != fiber.StatusForbidden { t.Fatalf( "a key set a laptop up: %d" , status ) }
}
