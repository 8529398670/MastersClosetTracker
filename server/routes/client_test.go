package routes

import (
	sha512 "crypto/sha512"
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

	db "github.com/8529398670/MastersClosetTracker/server/db"
	models "github.com/8529398670/MastersClosetTracker/server/models"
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

// raw is a request answered as bytes, with a print helper token when one
// is given.
func ( client *browser ) raw( t *testing.T , method string , path string , token ...string ) ( response *http.Response , body []byte ) {
	t.Helper()
	request , _ := http.NewRequest( method , path , nil )
	if client.cookie != "" { request.Header.Set( "Cookie" , client.cookie ) }
	if len( token ) > 0 { request.Header.Set( clientTokenHeader , token[ 0 ] ) }
	response , err := client.fixture.app.Test( request , fiber.TestConfig{ Timeout: 10 * time.Second } )
	if err != nil { t.Fatal( err ) }
	body , _ = io.ReadAll( response.Body )
	return
}

// withToken is a JSON request the way the helper sends one: its token in
// X-Closet-Helper, no cookie and no csrf token.
func ( fixture *authFixture ) withToken( t *testing.T , token string , method string , path string , body fiber.Map ) ( status int , reply map[ string ]any ) {
	t.Helper()
	raw , _ := json.Marshal( body )
	request , _ := http.NewRequest( method , path , strings.NewReader( string( raw ) ) )
	request.Header.Set( "Content-Type" , "application/json" )
	if token != "" { request.Header.Set( clientTokenHeader , token ) }
	response , err := fixture.app.Test( request , fiber.TestConfig{ Timeout: 10 * time.Second } )
	if err != nil { t.Fatal( err ) }
	text , _ := io.ReadAll( response.Body )
	status = response.StatusCode
	json.Unmarshal( text , &reply )
	return
}

// installToken is an install token, made the way Account makes one.
func installToken( t *testing.T , fixture *authFixture ) ( token string ) {
	t.Helper()
	admin := fixture.signIn( t , fixture.owner.ID )
	status , reply := send( t , admin , "/api/client/install" , fiber.Map{} )
	if status != fiber.StatusCreated { t.Fatalf( "install token: %d %v" , status , reply ) }
	token , _ = reply[ "token" ].( string )
	return
}

// helperToken is the token a helper gets for an install token.
func helperToken( t *testing.T , fixture *authFixture ) ( token string ) {
	t.Helper()
	status , reply := fixture.withToken( t , installToken( t , fixture ) , http.MethodPost , "/api/client/register" , fiber.Map{ "name": "front desk" } )
	if status != fiber.StatusOK { t.Fatalf( "register: %d %v" , status , reply ) }
	token , _ = reply[ "token" ].( string )
	return
}

func TestTheClientVersionAndBinary( t *testing.T ) {
	fixture := clientFixture( t , "macos-intel" )
	// The Account page asks with an admin's session.
	admin := fixture.signIn( t , fixture.owner.ID )
	status , reply := admin.do( t , http.MethodGet , "/api/client/version" , nil )
	if status != fiber.StatusOK || reply[ "version" ] != "test" { t.Fatalf( "%d %v" , status , reply ) }
	files := reply[ "files" ].( map[string]any )
	sum := sha512.Sum512( []byte( "program for windows" ) )
	if len( files ) != 3 || files[ "windows" ] != hex.EncodeToString( sum[ : ] ) || files[ "macos-intel" ] != nil { t.Fatalf( "%v" , files ) }

	// A changed file is hashed again.
	path := filepath.Join( fixture.handlers.ClientsDir , "closet-windows-amd64.exe" )
	os.WriteFile( path , []byte( "a newer program" ) , 0755 )
	os.Chtimes( path , time.Now().Add( time.Hour ) , time.Now().Add( time.Hour ) )
	_ , reply = admin.do( t , http.MethodGet , "/api/client/version" , nil )
	sum = sha512.Sum512( []byte( "a newer program" ) )
	if reply[ "files" ].( map[string]any )[ "windows" ] != hex.EncodeToString( sum[ : ] ) { t.Fatalf( "stale hash: %v" , reply )}
}

// Nothing about the helper is public: no token, no program and no list.
func TestTheClientNeedsAToken( t *testing.T ) {
	fixture := clientFixture( t )
	terminal := fixture.browser()
	for _ , path := range []string{ "/api/client/binary?os=linux" , "/api/client/version" } {
		if response , _ := terminal.raw( t , http.MethodGet , path ); response.StatusCode != fiber.StatusUnauthorized { t.Errorf( "%s with nothing: %d" , path , response.StatusCode ) }
		if response , _ := terminal.raw( t , http.MethodGet , path , "made.up" ); response.StatusCode != fiber.StatusUnauthorized { t.Errorf( "%s with a made-up token: %d" , path , response.StatusCode ) }
	}
	// Someone signed in who is not an admin does not get the hashes.
	if status , _ := fixture.signIn( t , fixture.alice.ID ).do( t , http.MethodGet , "/api/client/version" , nil ); status != fiber.StatusUnauthorized { t.Errorf( "a user's session: %d" , status ) }
	// Nor does an admin's session get the program: that is the command's.
	if response , _ := fixture.signIn( t , fixture.owner.ID ).raw( t , http.MethodGet , "/api/client/binary?os=linux" ); response.StatusCode != fiber.StatusUnauthorized { t.Errorf( "an admin's session fetched the program: %d" , response.StatusCode ) }
	// An admin API key is not a print helper token.
	key , _ , err := models.IssueAPIKey( fixture.store , fixture.owner.ID , "ops" , models.RoleAdmin , time.Hour )
	if err != nil { t.Fatal( err ) }
	if status , _ := fixture.withKey( t , key , http.MethodGet , "/api/client/version" , nil ); status != fiber.StatusUnauthorized { t.Errorf( "an API key: %d" , status ) }
	if status , _ := fixture.withKey( t , key , http.MethodPost , "/api/client/install" , nil ); status != fiber.StatusForbidden { t.Errorf( "an API key made an install token: %d" , status ) }
}

// The command fetches the program with its install token, and the helper
// spends that token, once, on one of its own.
func TestTheInstallCommandsToken( t *testing.T ) {
	fixture := clientFixture( t , "macos-intel" )
	terminal := fixture.browser()
	install := installToken( t , fixture )
	response , body := terminal.raw( t , http.MethodGet , "/api/client/binary?os=macos-arm64" , install )
	if response.StatusCode != fiber.StatusOK || response.Header.Get( "Content-Type" ) != "application/octet-stream" || string( body ) != "program for macos-arm64" { t.Fatalf( "%d %q" , response.StatusCode , body ) }
	if response , _ = terminal.raw( t , http.MethodGet , "/api/client/binary?os=beos" , install ); response.StatusCode != fiber.StatusBadRequest { t.Fatalf( "unknown os: %d" , response.StatusCode ) }
	if response , _ = terminal.raw( t , http.MethodGet , "/api/client/binary?os=macos-intel" , install ); response.StatusCode != fiber.StatusServiceUnavailable { t.Fatalf( "missing program: %d" , response.StatusCode ) }

	status , reply := fixture.withToken( t , install , http.MethodPost , "/api/client/register" , fiber.Map{ "name": "front desk" } )
	helper , _ := reply[ "token" ].( string )
	if status != fiber.StatusOK || helper == "" { t.Fatalf( "register: %d %v" , status , reply ) }
	// Spent: it neither registers again nor fetches.
	if status , _ = fixture.withToken( t , install , http.MethodPost , "/api/client/register" , fiber.Map{} ); status != fiber.StatusUnauthorized { t.Errorf( "registered twice: %d" , status ) }
	if response , _ = terminal.raw( t , http.MethodGet , "/api/client/binary?os=linux" , install ); response.StatusCode != fiber.StatusUnauthorized { t.Errorf( "a spent install token fetched: %d" , response.StatusCode ) }
	// The helper's own token updates, and registers nothing.
	if response , _ = terminal.raw( t , http.MethodGet , "/api/client/version" , helper ); response.StatusCode != fiber.StatusOK { t.Errorf( "helper version: %d" , response.StatusCode ) }
	if response , _ = terminal.raw( t , http.MethodGet , "/api/client/binary?os=linux" , helper ); response.StatusCode != fiber.StatusOK { t.Errorf( "helper binary: %d" , response.StatusCode ) }
	if status , _ = fixture.withToken( t , helper , http.MethodPost , "/api/client/register" , fiber.Map{} ); status != fiber.StatusUnauthorized { t.Errorf( "a helper token registered: %d" , status ) }
	// Neither kind is an API key anywhere else.
	for _ , token := range []string{ install , helper } {
		if status , _ = fixture.withKey( t , token , http.MethodGet , "/api/me" , nil ); status != fiber.StatusUnauthorized { t.Errorf( "a print helper token as an API key: %d" , status ) }
		if status , _ = fixture.withToken( t , token , http.MethodGet , "/api/me" , nil ); status != fiber.StatusUnauthorized { t.Errorf( "a print helper token reached /api/me: %d" , status ) }
	}
}

// An install token stops working after its 15 minutes.
func TestAnInstallTokenExpires( t *testing.T ) {
	fixture := clientFixture( t )
	install := installToken( t , fixture )
	id , _ , _ := strings.Cut( install , "." )
	past := time.Now().UTC().Add( -time.Minute )
	if err := fixture.store.UpdateValue( db.BucketClientTokens , []byte( id ) , func() any { return &models.ClientToken{} } , func( item any ) error {
		item.( *models.ClientToken ).ExpiresAt = &past
		return nil
	} ); err != nil { t.Fatal( err ) }
	if response , _ := fixture.browser().raw( t , http.MethodGet , "/api/client/binary?os=linux" , install ); response.StatusCode != fiber.StatusUnauthorized { t.Errorf( "expired fetched: %d" , response.StatusCode ) }
	if status , _ := fixture.withToken( t , install , http.MethodPost , "/api/client/register" , fiber.Map{} ); status != fiber.StatusUnauthorized { t.Errorf( "expired registered: %d" , status ) }
}

// Only an admin's own browser session makes install tokens.
func TestOnlyAnAdminMakesAnInstallToken( t *testing.T ) {
	fixture := clientFixture( t )
	if status , _ := send( t , fixture.signIn( t , fixture.alice.ID ) , "/api/client/install" , fiber.Map{} ); status != fiber.StatusForbidden { t.Errorf( "a user: %d" , status ) }
	if status , _ := fixture.browser().post( t , "/api/client/install" , fiber.Map{} ); status != fiber.StatusUnauthorized { t.Errorf( "nobody: %d" , status ) }
	key , stored , err := models.IssueAPIKey( fixture.store , fixture.owner.ID , "portal" , models.RoleAdmin , time.Hour )
	if err != nil { t.Fatal( err ) }
	if status , reply := send( t , fixture.signIn( t , fixture.owner.ID ) , "/api/keys/" + stored.ID + "/sign-in" , fiber.Map{ "may_sign_in": true } ); status != fiber.StatusOK { t.Fatalf( "%d %v" , status , reply ) }
	if status , _ := send( t , keyBornSession( t , fixture , key ) , "/api/client/install" , fiber.Map{} ); status != fiber.StatusForbidden { t.Errorf( "a session a key's link opened: %d" , status ) }
}

// Admins list the helpers and revoke one, which stops it at once. A copy
// installed over another gives the other's token up.
func TestRevokingAHelper( t *testing.T ) {
	fixture := clientFixture( t )
	first := helperToken( t , fixture )
	status , reply := fixture.withToken( t , installToken( t , fixture ) , http.MethodPost , "/api/client/register" , fiber.Map{ "name": "front desk" , "replaces": first } )
	second , _ := reply[ "token" ].( string )
	if status != fiber.StatusOK { t.Fatalf( "%d %v" , status , reply ) }
	if response , _ := fixture.browser().raw( t , http.MethodGet , "/api/client/version" , first ); response.StatusCode != fiber.StatusUnauthorized { t.Errorf( "the replaced copy still works: %d" , response.StatusCode ) }

	admin := fixture.signIn( t , fixture.owner.ID )
	status , reply = admin.do( t , http.MethodGet , "/api/client/helpers" , nil )
	helpers , _ := reply[ "helpers" ].( []any )
	if status != fiber.StatusOK || len( helpers ) != 2 { t.Fatalf( "%d %v" , status , reply ) }
	newest := helpers[ 0 ].( map[string]any )
	if newest[ "name" ] != "front desk" || newest[ "revoked_at" ] != nil || newest[ "created_by_name" ] == "" { t.Fatalf( "%v" , newest ) }
	if status , _ = fixture.signIn( t , fixture.alice.ID ).do( t , http.MethodGet , "/api/client/helpers" , nil ); status != fiber.StatusForbidden { t.Errorf( "a user listed helpers: %d" , status ) }

	if status , reply = send( t , admin , "/api/client/helpers/" + newest[ "id" ].( string ) + "/revoke" , fiber.Map{} ); status != fiber.StatusOK { t.Fatalf( "%d %v" , status , reply ) }
	if response , _ := fixture.browser().raw( t , http.MethodGet , "/api/client/binary?os=linux" , second ); response.StatusCode != fiber.StatusUnauthorized { t.Errorf( "a revoked helper fetched: %d" , response.StatusCode ) }
	if status , _ = send( t , admin , "/api/client/helpers/nothing/revoke" , fiber.Map{} ); status != fiber.StatusNotFound { t.Errorf( "no such helper: %d" , status ) }
}
