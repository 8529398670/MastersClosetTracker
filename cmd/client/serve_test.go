package main

import (
	json "encoding/json"
	http "net/http"
	httptest "net/http/httptest"
	strings "strings"
	testing "testing"
	time "time"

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
	if behind != nil { made.closet = behind.URL }
	return
}

type call struct {
	method , path , origin , kind , body , secret string
	host string
}

func ( helper *helper ) try( each call ) ( answer *httptest.ResponseRecorder ) {
	request := httptest.NewRequest( each.method , each.path , strings.NewReader( each.body ) )
	request.Host = address
	if each.host != "" { request.Host = each.host }
	if each.origin != "" { request.Header.Set( "Origin" , each.origin ) }
	if each.kind != "" { request.Header.Set( "Content-Type" , each.kind ) }
	if each.secret != "" { request.Header.Set( secretHeader , each.secret ) }
	answer = httptest.NewRecorder()
	helper.ServeHTTP( answer , request )
	return
}

// Only the closet's own page may print.
func TestWhoMayPrint( t *testing.T ) {
	helper , printed , stopped := testHelper( t , nil )
	good := `{"printer":"Labels","speed":2,"width":4,"height":6,"tickets":[{"family":"Family Size ( 1 )","barcode":"123"}]}`
	many := strings.Replace( good , `[{` , `[` + strings.Repeat( `{},` , maxTickets ) + `{` , 1 )
	json_kind := "application/json"
	for _ , each := range []struct{ name string; call call; status , printed int }{
		{ "the closet" , call{ method: "POST" , path: "/print" , origin: closetForTests , kind: json_kind , body: good } , 200 , 1 },
		{ "a page from this computer" , call{ method: "POST" , path: "/print" , origin: self , kind: json_kind , body: good } , 403 , 0 },
		{ "another site" , call{ method: "POST" , path: "/print" , origin: "https://example.com" , kind: json_kind , body: good } , 403 , 0 },
		{ "the closet without https" , call{ method: "POST" , path: "/print" , origin: "http://closet.example.org" , kind: json_kind , body: good } , 403 , 0 },
		{ "no origin" , call{ method: "POST" , path: "/print" , kind: json_kind , body: good } , 403 , 0 },
		{ "another name for this computer" , call{ method: "POST" , path: "/print" , origin: closetForTests , kind: json_kind , body: good , host: "evil.example:5961" } , 403 , 0 },
		{ "a plain form" , call{ method: "POST" , path: "/print" , origin: closetForTests , kind: "text/plain" , body: good } , 400 , 0 },
		{ "an unknown printer" , call{ method: "POST" , path: "/print" , origin: closetForTests , kind: json_kind , body: strings.Replace( good , "Labels" , "-o" , 1 ) } , 409 , 0 },
		{ "a ticket to look at" , call{ method: "POST" , path: "/pdf" , origin: closetForTests , kind: json_kind , body: good } , 200 , 0 },
		{ "another site looking" , call{ method: "POST" , path: "/pdf" , origin: "https://example.com" , kind: json_kind , body: good } , 403 , 0 },
		{ "too many to look at" , call{ method: "POST" , path: "/pdf" , origin: closetForTests , kind: json_kind , body: many } , 400 , 0 },
		{ "too many" , call{ method: "POST" , path: "/print" , origin: closetForTests , kind: json_kind , body: many } , 400 , 0 },
		{ "a huge page" , call{ method: "POST" , path: "/print" , origin: closetForTests , kind: json_kind , body: strings.Replace( good , `"width":4` , `"width":4000` , 1 ) } , 400 , 0 },
		{ "the question before" , call{ method: "OPTIONS" , path: "/print" , origin: closetForTests } , 204 , 0 },
		{ "the question of another site" , call{ method: "OPTIONS" , path: "/print" , origin: "https://example.com" } , 403 , 0 },
		{ "a page stopping it" , call{ method: "POST" , path: "/stop" , origin: closetForTests , kind: json_kind , body: "{}" } , 403 , 0 },
		{ "a page with the secret" , call{ method: "POST" , path: "/stop" , origin: self , secret: "secret" } , 403 , 0 },
		{ "the wrong secret" , call{ method: "POST" , path: "/stop" , secret: "guess" } , 403 , 0 },
		{ "a page anywhere else" , call{ method: "GET" , path: "/" , origin: closetForTests } , 403 , 0 },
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

// A ticket opens in a new tab by its address alone, for a while.
func TestLookingAtATicket( t *testing.T ) {
	helper , _ , _ := testHelper( t , nil )
	order := call{ method: "POST" , path: "/pdf" , origin: closetForTests , kind: "application/json" , body: `{"printer":"","speed":2,"width":4,"height":6,"tickets":[{"family":"Family Size ( 1 )","barcode":"123"}]}` }
	make := func() ( path string ) {
		var made struct{ Path string `json:"path"` }
		if err := json.Unmarshal( helper.try( order ).Body.Bytes() , &made ); err != nil || made.Path == "" { t.Fatalf( "no path: %v" , err ) }
		path = made.Path
		return
	}
	first := make()
	shown := helper.try( call{ method: "GET" , path: first } )
	if shown.Code != 200 || strings.HasPrefix( shown.Body.String() , "%PDF" ) == false || shown.Header().Get( "Content-Type" ) != "application/pdf" || shown.Header().Get( "Cache-Control" ) != "no-store" { t.Errorf( "%d %v" , shown.Code , shown.Header() ) }
	for name , each := range map[string]struct{ call call; status int }{
		"a guess": { call{ method: "GET" , path: "/ticket/" + strings.Repeat( "0" , 32 ) + ".pdf" } , 404 },
		"no id": { call{ method: "GET" , path: "/ticket/.pdf" } , 404 },
		"a script elsewhere": { call{ method: "GET" , path: first , origin: "https://example.com" } , 403 },
		"another name for this computer": { call{ method: "GET" , path: first , host: "evil.example:5961" } , 403 },
	} {
		if answer := helper.try( each.call ); answer.Code != each.status || strings.Contains( answer.Body.String() , "%PDF" ) { t.Errorf( "%s: %d" , name , answer.Code ) }
	}
	for range maxViews { make() }
	if answer := helper.try( call{ method: "GET" , path: first } ); answer.Code != 404 || len( helper.views ) != maxViews { t.Errorf( "the oldest is still there: %d, %d" , answer.Code , len( helper.views ) ) }
	last := make()
	helper.views[ maxViews - 1 ].made = time.Now().Add( -viewFor )
	if answer := helper.try( call{ method: "GET" , path: last } ); answer.Code != 404 { t.Errorf( "an old one opened: %d" , answer.Code ) }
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

// Any page may find something answering, but only the closet's reads it.
func TestTheClosetSeesItRuns( t *testing.T ) {
	helper , _ , _ := testHelper( t , nil )
	for origin , want := range map[string]string{ closetForTests: closetForTests , "https://example.com": "" , "": "" } {
		answer := helper.try( call{ method: "GET" , path: "/health" , origin: origin } )
		if got := answer.Header().Get( "Access-Control-Allow-Origin" ); answer.Code != 200 || got != want { t.Errorf( "%q: %d, allowed %q" , origin , answer.Code , got ) }
	}
}
