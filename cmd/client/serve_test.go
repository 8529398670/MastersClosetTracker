package main

import (
	json "encoding/json"
	io "io"
	http "net/http"
	httptest "net/http/httptest"
	os "os"
	filepath "path/filepath"
	strings "strings"
	testing "testing"

	ticket "github.com/8529398670/MastersClosetTracker/cmd/client/ticket"
)

const closetForTests = "https://closet.example.org"

// testHelper is a client for closetForTests whose server is behind, if not nil.
func testHelper( t *testing.T , behind *httptest.Server ) ( made *helper , printed *int , stopped *bool ) {
	t.Helper()
	printed , stopped = new( int ) , new( bool )
	folder := t.TempDir()
	made = &helper{ folder: folder , closet: closetForTests , settings: settings{ Closet: closetForTests , Secret: "secret" } , stop: func() { *stopped = true } ,
		printers: func() ( list []printer , err error ) { list = withPins( []printer{ { Name: "Labels" } } ); return } ,
		send: func( string , int , float64 , float64 , []ticket.Ticket ) ( on paper , err error ) { *printed++; return } }
	origin := closetForTests
	if behind != nil { origin = behind.URL }
	made.releases = openReleases( folder , origin , http.DefaultClient )
	relay , err := newRelay( origin , openSession( folder ) , http.DefaultTransport , make( chan struct{} , 1 ) )
	if err != nil { t.Fatal( err ) }
	made.relay = relay
	return
}

type call struct {
	method , path , origin , kind , body , cookie , site , secret string
	host string
}

func ( helper *helper ) try( each call ) ( answer *httptest.ResponseRecorder ) {
	request := httptest.NewRequest( each.method , each.path , strings.NewReader( each.body ) )
	request.Host = address
	if each.host != "" { request.Host = each.host }
	if each.origin != "" { request.Header.Set( "Origin" , each.origin ) }
	if each.kind != "" { request.Header.Set( "Content-Type" , each.kind ) }
	if each.cookie != "" { request.AddCookie( &http.Cookie{ Name: pairCookie , Value: each.cookie } ) }
	if each.site != "" { request.Header.Set( "Sec-Fetch-Site" , each.site ) }
	if each.secret != "" { request.Header.Set( secretHeader , each.secret ) }
	answer = httptest.NewRecorder()
	helper.ServeHTTP( answer , request )
	return
}

// Only the closet's page may print: its own, or this program's with a
// browser that was let in.
func TestWhoMayPrint( t *testing.T ) {
	helper , printed , stopped := testHelper( t , nil )
	helper.settings.admit( "let-in" )
	good := `{"printer":"Labels","speed":2,"width":4,"height":6,"tickets":[{"family":"Family Size ( 1 )","barcode":"123"}]}`
	many := strings.Replace( good , `[{` , `[` + strings.Repeat( `{},` , maxTickets ) + `{` , 1 )
	json_kind := "application/json"
	for _ , each := range []struct{ name string; call call; status , printed int }{
		{ "the closet" , call{ method: "POST" , path: "/print" , origin: closetForTests , kind: json_kind , body: good } , 200 , 1 },
		{ "this program's page" , call{ method: "POST" , path: "/print" , origin: self , kind: json_kind , body: good , cookie: "let-in" , site: "same-origin" } , 200 , 1 },
		{ "this program's page, not let in" , call{ method: "POST" , path: "/print" , origin: self , kind: json_kind , body: good , cookie: "stranger" } , 403 , 0 },
		{ "another site" , call{ method: "POST" , path: "/print" , origin: "https://example.com" , kind: json_kind , body: good } , 403 , 0 },
		{ "another site with the cookie" , call{ method: "POST" , path: "/print" , origin: "https://example.com" , kind: json_kind , body: good , cookie: "let-in" , site: "cross-site" } , 403 , 0 },
		{ "the closet without https" , call{ method: "POST" , path: "/print" , origin: "http://closet.example.org" , kind: json_kind , body: good } , 403 , 0 },
		{ "no origin" , call{ method: "POST" , path: "/print" , kind: json_kind , body: good } , 403 , 0 },
		{ "another name for this computer" , call{ method: "POST" , path: "/print" , origin: closetForTests , kind: json_kind , body: good , host: "evil.example:5961" } , 403 , 0 },
		{ "a plain form" , call{ method: "POST" , path: "/print" , origin: closetForTests , kind: "text/plain" , body: good } , 400 , 0 },
		{ "an unknown printer" , call{ method: "POST" , path: "/print" , origin: closetForTests , kind: json_kind , body: strings.Replace( good , "Labels" , "-o" , 1 ) } , 409 , 0 },
		{ "too many" , call{ method: "POST" , path: "/print" , origin: closetForTests , kind: json_kind , body: many } , 400 , 0 },
		{ "a huge page" , call{ method: "POST" , path: "/print" , origin: closetForTests , kind: json_kind , body: strings.Replace( good , `"width":4` , `"width":4000` , 1 ) } , 400 , 0 },
		{ "the question before" , call{ method: "OPTIONS" , path: "/print" , origin: closetForTests } , 204 , 0 },
		{ "the question of another site" , call{ method: "OPTIONS" , path: "/print" , origin: "https://example.com" } , 403 , 0 },
		{ "a page stopping it" , call{ method: "POST" , path: "/stop" , origin: closetForTests , kind: json_kind , body: "{}" } , 403 , 0 },
		{ "a page with the secret" , call{ method: "POST" , path: "/stop" , origin: self , secret: "secret" } , 403 , 0 },
		{ "the wrong secret" , call{ method: "POST" , path: "/stop" , secret: "guess" } , 403 , 0 },
	} {
		*printed = 0
		answer := helper.try( each.call )
		allowed := answer.Header().Get( "Access-Control-Allow-Origin" )
		if answer.Code != each.status || *printed != each.printed { t.Errorf( "%s: %d, printed %d: %s" , each.name , answer.Code , *printed , answer.Body ) }
		if each.status == http.StatusForbidden && allowed != "" { t.Errorf( "%s: may read the answer" , each.name ) }
	}
	if *stopped { t.Error( "stopped without the secret" ) }
	if answer := helper.try( call{ method: "POST" , path: "/stop" , secret: "secret" } ); answer.Code != 200 || *stopped == false { t.Errorf( "the secret did not stop it: %d" , answer.Code ) }
}

// A browser is let in once, with a code from the running copy, and then
// reaches the server through it; nothing else does.
func TestLettingABrowserIn( t *testing.T ) {
	var heard *http.Request
	behind := httptest.NewServer( http.HandlerFunc( func( w http.ResponseWriter , r *http.Request ) {
		heard = r
		http.SetCookie( w , &http.Cookie{ Name: "session" , Value: "signed-in" , Path: "/" , MaxAge: 3600 , HttpOnly: true } )
		w.Header().Set( "Strict-Transport-Security" , "max-age=1" )
		_ , _ = io.WriteString( w , `{"ok":true}` )
	} ) )
	defer behind.Close()
	helper , _ , _ := testHelper( t , behind )
	helper.closet = behind.URL
	if err := saveSettings( helper.folder , helper.settings ); err != nil { t.Fatal( err ) }

	if answer := helper.try( call{ method: "GET" , path: "/api/me" , site: "same-origin" } ); answer.Code != 403 || heard != nil { t.Fatalf( "a stranger reached the server: %d" , answer.Code ) }
	if answer := helper.try( call{ method: "POST" , path: "/local/pair-code" , origin: self , secret: "secret" } ); answer.Code != 403 { t.Errorf( "a page got a code: %d" , answer.Code ) }
	if answer := helper.try( call{ method: "POST" , path: "/pair" , origin: self , kind: "application/json" , body: `{"code":"guess"}` } ); answer.Code != 403 { t.Errorf( "a guessed code worked: %d" , answer.Code ) }

	asked := helper.try( call{ method: "POST" , path: "/local/pair-code" , secret: "secret" } )
	var reply struct{ Code string `json:"code"` }
	if err := json.NewDecoder( asked.Body ).Decode( &reply ); err != nil || reply.Code == "" { t.Fatalf( "no code: %d %v" , asked.Code , err ) }
	body := `{"code":"` + reply.Code + `"}`
	if answer := helper.try( call{ method: "POST" , path: "/pair" , origin: "https://example.com" , kind: "application/json" , body: body } ); answer.Code != 403 { t.Errorf( "another site used the code: %d" , answer.Code ) }
	paired := helper.try( call{ method: "POST" , path: "/pair" , origin: self , kind: "application/json" , body: body } )
	cookies := paired.Result().Cookies()
	if paired.Code != 204 || len( cookies ) != 1 || cookies[ 0 ].Name != pairCookie || cookies[ 0 ].HttpOnly == false || cookies[ 0 ].SameSite != http.SameSiteStrictMode { t.Fatalf( "not let in: %d %v" , paired.Code , cookies ) }
	if answer := helper.try( call{ method: "POST" , path: "/pair" , origin: self , kind: "application/json" , body: body } ); answer.Code != 403 { t.Errorf( "a code worked twice: %d" , answer.Code ) }
	if kept , err := readSettings( helper.folder ); err != nil || kept.admitted( cookies[ 0 ].Value ) == false { t.Errorf( "the browser was not remembered: %v" , err ) }
	content , _ := os.ReadFile( filepath.Join( helper.folder , "settings.json" ) )
	if strings.Contains( string( content ) , cookies[ 0 ].Value ) { t.Error( "settings.json holds the cookie itself" ) }

	cookie := cookies[ 0 ].Value
	if answer := helper.try( call{ method: "GET" , path: "/api/me" , cookie: cookie , site: "cross-site" } ); answer.Code != 403 { t.Errorf( "another site read through it: %d" , answer.Code ) }
	if answer := helper.try( call{ method: "POST" , path: "/api/x" , cookie: cookie , origin: "https://example.com" } ); answer.Code != 403 { t.Errorf( "another site posted through it: %d" , answer.Code ) }
	heard = nil
	answer := helper.try( call{ method: "GET" , path: "/api/me" , cookie: cookie , site: "same-origin" } )
	if answer.Code != 200 || heard == nil { t.Fatalf( "a browser let in did not reach the server: %d %s" , answer.Code , answer.Body ) }
	if heard.Header.Get( "Cookie" ) != "" || heard.Header.Get( "Sec-Fetch-Site" ) != "" { t.Errorf( "the browser's cookies went on: %q" , heard.Header.Get( "Cookie" ) ) }
	if answer.Header().Get( "Set-Cookie" ) != "" || answer.Header().Get( "Strict-Transport-Security" ) != "" { t.Error( "the server's cookie came back to the browser" ) }
	helper.try( call{ method: "GET" , path: "/api/me" , cookie: cookie , site: "same-origin" } )
	if got , err := heard.Cookie( "session" ); err != nil || got.Value != "signed-in" { t.Errorf( "the laptop's sign-in was not sent: %v" , err ) }

	// The key it holds while the closet is unlocked: only for the page let in.
	const token = `{"token":"e2eedb-ck.test"}`
	if answer := helper.try( call{ method: "POST" , path: "/local/held" , origin: "https://example.com" , cookie: cookie , kind: "application/json" , body: token } ); answer.Code != 403 { t.Errorf( "another site gave it a key: %d" , answer.Code ) }
	if answer := helper.try( call{ method: "POST" , path: "/local/held" , origin: self , cookie: cookie , kind: "application/json" , body: token } ); answer.Code != 200 { t.Fatalf( "the page could not give it the key: %d" , answer.Code ) }
	helper.try( call{ method: "POST" , path: "/local/held/texts" , origin: self , cookie: cookie , kind: "application/json" , body: `{"texts":[["sealed","opened"]]}` } )
	for _ , stranger := range []call{
		{ method: "GET" , path: "/local/held" , site: "same-origin" },
		{ method: "GET" , path: "/local/held" , cookie: cookie , site: "cross-site" },
		{ method: "GET" , path: "/local/held/texts" , cookie: cookie , site: "same-site" },
		{ method: "GET" , path: "/local/held" , cookie: cookie , site: "same-origin" , host: "evil.example:5961" },
	} {
		if answer := helper.try( stranger ); answer.Code == 200 || strings.Contains( answer.Body.String() , "e2eedb-ck" ) { t.Errorf( "%+v read the key: %d" , stranger , answer.Code ) }
	}
	read := func( path string ) ( body string ) {
		body = helper.try( call{ method: "GET" , path: path , cookie: cookie , site: "same-origin" } ).Body.String()
		return
	}
	if strings.Contains( read( "/local/held" ) , "e2eedb-ck.test" ) == false || strings.Contains( read( "/local/held/texts" ) , "opened" ) == false { t.Error( "the page did not get back what it gave" ) }
	helper.try( call{ method: "POST" , path: "/local/held/lock" , origin: self , cookie: cookie , kind: "application/json" , body: "{}" } )
	if strings.Contains( read( "/local/held" ) , "e2eedb-ck" ) || strings.Contains( read( "/local/held/texts" ) , "opened" ) { t.Error( "locking left the key or the texts" ) }
}

func TestClosetOrigin( t *testing.T ) {
	for address , want := range map[string]string{
		"https://Closet.example.org/check-in": "https://closet.example.org" , "https://closet.example.org:443": "https://closet.example.org",
		"https://closet.example.org:8443": "https://closet.example.org:8443" , "http://localhost:26870": "http://localhost:26870",
		"http://closet.example.org": "" , "closet.example.org": "" , "*": "" , "": "" ,
	} {
		if origin , err := closetOrigin( address ); origin != want || ( err == nil ) != ( want != "" ) { t.Errorf( "%q: %q, %v" , address , origin , err ) }
	}
}
