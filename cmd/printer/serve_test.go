package main

import (
	http "net/http"
	httptest "net/http/httptest"
	strings "strings"
	testing "testing"

	ticket "github.com/8529398670/MastersClosetTracker/cmd/printer/ticket"
)

// Only the closet's own page may print, and only on a printer there is.
func TestWhoMayPrint( t *testing.T ) {
	printed , stopped := 0 , false
	helper := &helper{ settings: settings{ Closets: []string{ "https://closet.example.org" } , Secret: "secret" } , stop: func() { stopped = true } ,
		printers: func() ( names []string , err error ) { names = []string{ "Labels" }; return } ,
		send: func( string , int , float64 , float64 , []ticket.Ticket ) ( on paper , err error ) { printed++; return } }
	good := `{"printer":"Labels","speed":2,"width":4,"height":6,"tickets":[{"family":"Family Size ( 1 )","barcode":"123"}]}`
	many := strings.Replace( good , `[{` , `[` + strings.Repeat( `{},` , maxTickets ) + `{` , 1 )
	for _ , each := range []struct{ name , method , path , host , origin , kind , body string; status , printed int }{
		{ "the closet" , "POST" , "/print" , address , "https://closet.example.org" , "application/json" , good , 200 , 1 },
		{ "another site" , "POST" , "/print" , address , "https://example.com" , "application/json" , good , 403 , 0 },
		{ "the closet without https" , "POST" , "/print" , address , "http://closet.example.org" , "application/json" , good , 403 , 0 },
		{ "no origin" , "POST" , "/print" , address , "" , "application/json" , good , 403 , 0 },
		{ "another name for this computer" , "POST" , "/print" , "evil.example:5961" , "https://closet.example.org" , "application/json" , good , 403 , 0 },
		{ "a plain form" , "POST" , "/print" , address , "https://closet.example.org" , "text/plain" , good , 400 , 0 },
		{ "an unknown printer" , "POST" , "/print" , address , "https://closet.example.org" , "application/json" , strings.Replace( good , "Labels" , "-o" , 1 ) , 409 , 0 },
		{ "too many" , "POST" , "/print" , address , "https://closet.example.org" , "application/json" , many , 400 , 0 },
		{ "a huge page" , "POST" , "/print" , address , "https://closet.example.org" , "application/json" , strings.Replace( good , `"width":4` , `"width":4000` , 1 ) , 400 , 0 },
		{ "the question before" , "OPTIONS" , "/print" , address , "https://closet.example.org" , "" , "" , 204 , 0 },
		{ "the question of another site" , "OPTIONS" , "/print" , address , "https://example.com" , "" , "" , 403 , 0 },
		{ "a page stopping it" , "POST" , "/stop" , address , "https://closet.example.org" , "application/json" , "{}" , 403 , 0 },
	} {
		printed = 0
		request := httptest.NewRequest( each.method , each.path , strings.NewReader( each.body ) )
		request.Host = each.host
		if each.origin != "" { request.Header.Set( "Origin" , each.origin ) }
		request.Header.Set( "Content-Type" , each.kind )
		answer := httptest.NewRecorder()
		helper.ServeHTTP( answer , request )
		allowed := answer.Header().Get( "Access-Control-Allow-Origin" )
		if answer.Code != each.status || printed != each.printed { t.Errorf( "%s: %d, printed %d: %s" , each.name , answer.Code , printed , answer.Body ) }
		if each.status == http.StatusForbidden && allowed != "" { t.Errorf( "%s: may read the answer" , each.name ) }
	}
	if stopped { t.Error( "stopped without the secret" ) }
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
