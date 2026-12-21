package main

import (
	http "net/http"
	httptest "net/http/httptest"
	os "os"
	regexp "regexp"
	strings "strings"
	testing "testing"
)

var testKey = "B" + strings.Repeat( "A" , 86 )

func testSite( t *testing.T ) ( made *site ) {
	t.Helper()
	made , err := newSite( Settings{ Calendar: "https://calendar.google.com/calendar/embed?src=example" , ICal: "https://calendar.google.com/calendar/ical/example/public/basic.ics" , Key: testKey } , ".." )
	if err != nil { t.Fatal( err ) }
	return
}

func ask( made *site , method string , path string , body string , headers map[string]string ) ( answer *httptest.ResponseRecorder ) {
	request := httptest.NewRequest( method , "https://example.org" + path , strings.NewReader( body ) )
	for name , value := range headers { request.Header.Set( name , value ) }
	answer = httptest.NewRecorder()
	made.ServeHTTP( answer , request )
	return
}

// Every file a page asks for is served, and the image has every file the
// server reads.
func TestFiles( t *testing.T ) {
	made := testSite( t )
	source := regexp.MustCompile( `(?:src|href)="(/[^"]*)"` )
	for _ , page := range []string{ "/" , "/join" } {
		answer := ask( made , "GET" , page , "" , nil )
		if answer.Code != 200 || strings.Contains( answer.Body.String() , "{{" ) || strings.Contains( answer.Body.String() , testKey ) == false { t.Errorf( "%s: %d" , page , answer.Code ) }
		for _ , found := range source.FindAllStringSubmatch( answer.Body.String() , -1 ) {
			if got := ask( made , "GET" , found[ 1 ] , "" , nil ); got.Code != 200 { t.Errorf( "%s needs %s: %d" , page , found[ 1 ] , got.Code ) }
		}
	}
	dockerfile , err := os.ReadFile( "../docker/site/Dockerfile" )
	if err != nil { t.Fatal( err ) }
	for at := range shared {
		if strings.Contains( string( dockerfile ) , "static" + at + " " ) == false { t.Errorf( "docker/site/Dockerfile does not copy static%s" , at ) }
	}
	if worker := ask( made , "GET" , "/sw.js" , "" , nil ).Body.String(); strings.Contains( worker , "{{" ) || strings.Contains( worker , `"/join"` ) == false { t.Error( "the service worker was not filled in" ) }
}

// Pages and the service worker ask for every script and stylesheet by its
// version, so a phone never runs a kept one from before with a new page.
func TestVersions( t *testing.T ) {
	made := testSite( t )
	worker := ask( made , "GET" , "/sw.js" , "" , nil ).Body.String()
	for _ , page := range []string{ "/" , "/join" } {
		found := regexp.MustCompile( `(?:src|href)="(/[^"]*\.(?:js|css)[^"]*)"` ).FindAllStringSubmatch( ask( made , "GET" , page , "" , nil ).Body.String() , -1 )
		if len( found ) == 0 { t.Errorf( "%s asks for nothing" , page ) }
		for _ , each := range found {
			name , version , _ := strings.Cut( each[ 1 ] , "?v=" )
			if version == "" || `"` + version + `"` != made.files[ name ].tag { t.Errorf( "%s: %s has no version of its content" , page , each[ 1 ] ) }
			if strings.Contains( worker , `"` + each[ 1 ] + `"` ) == false || strings.Contains( worker , `"` + name + `"` ) { t.Errorf( "the service worker does not keep %s by its version" , each[ 1 ] ) }
		}
	}
}

// Every word the website's scripts ask for is in what it gets.
func TestWords( t *testing.T ) {
	made := testSite( t )
	language := string( made.files[ "/api/language" ].content )
	for _ , name := range []string{ "site/www/index.html" , "site/www/join.html" , "site/www/home.js" , "site/www/join.js" , "site/www/edit_form.js" , "static/js/closet/family_form.js" } {
		content , err := os.ReadFile( "../" + name )
		if err != nil { t.Fatal( err ) }
		for _ , found := range regexp.MustCompile( `(?:i18n(?:-attr)?="[^"]*site\.|text\( (?:pass|kept|editing) \? "|Phone\.(?:text|notice)\( "|ClosetPieces\.text\( "|word\( ")([a-z_]+)"` ).FindAllStringSubmatch( string( content ) , -1 ) {
			if strings.HasSuffix( found[ 1 ] , "_" ) == false && strings.Contains( language , `"` + found[ 1 ] + `":"` ) == false &&
				strings.Contains( "barcode add_barcode remove_barcode remove_barcode_confirm ticket_name_default" , found[ 1 ] ) == false { t.Errorf( "%s: no words for %s" , name , found[ 1 ] ) }
		}
	}
	if strings.Contains( language , "website_key" ) || strings.Contains( language , "pin_wrong" ) { t.Error( "the closet app's own words are served" ) }
}

func TestOnlyItsOwn( t *testing.T ) {
	made := testSite( t )
	for _ , path := range []string{ "/index.html" , "/js/closet/desk.js" , "/js/app.js" , "/config/config.yaml" , "/../main.go" , "/static/js/dom.js" , "/api/me" , "/vendor/" , "/site/www/sw.js" } {
		if got := ask( made , "GET" , path , "" , nil ); got.Code != 404 { t.Errorf( "%s: %d" , path , got.Code ) }
	}
	if got := ask( made , "POST" , "/" , "" , nil ); got.Code != 405 { t.Errorf( "POST /: %d" , got.Code ) }
	if got := ask( made , "GET" , "/" , "" , nil ); strings.Contains( got.Header().Get( "Content-Security-Policy" ) , "frame-src https://calendar.google.com;" ) == false { t.Error( got.Header() ) }
}

func TestKeep( t *testing.T ) {
	made := testSite( t )
	good := map[string]string{ "Origin": "https://example.org" , "Content-Type": "application/json" }
	got := ask( made , "POST" , "/keep" , `{"pass":"9123456789","code":"MC2-ABC234","ticket":"ABC234"}` , good )
	cookies := strings.Join( got.Header().Values( "Set-Cookie" ) , "\n" )
	if got.Code != 204 || strings.Count( cookies , "Max-Age=34560000; Secure; SameSite=Strict" ) != 3 || strings.Contains( cookies , "mct-pass=9123456789;" ) == false { t.Errorf( "%d %s" , got.Code , cookies ) }
	got = ask( made , "POST" , "/keep" , `{}` , good )
	if strings.Count( strings.Join( got.Header().Values( "Set-Cookie" ) , "\n" ) , "Max-Age=0" ) != 3 { t.Error( "forgetting does not remove the cookies" ) }
	for name , each := range map[string]struct{ body string; headers map[string]string; code int }{
		"another website": { `{"pass":"1"}` , map[string]string{ "Origin": "https://example.com" , "Content-Type": "application/json" } , 403 },
		"no origin":       { `{"pass":"1"}` , map[string]string{ "Content-Type": "application/json" } , 403 },
		"a form":          { `{"pass":"1"}` , map[string]string{ "Origin": "https://example.org" , "Content-Type": "text/plain" } , 403 },
		"not a barcode":   { `{"pass":"1; Domain=x"}` , good , 400 },
		"not a code":      { `{"code":"hello"}` , good , 400 },
		"not a ticket":    { `{"ticket":"Maria Sample"}` , good , 400 },
		"too large":       { `{"code":"MC2-` + strings.Repeat( "A" , 5000 ) + `"}` , good , 400 },
	} {
		if got := ask( made , "POST" , "/keep" , each.body , each.headers ); got.Code != each.code || len( got.Header().Values( "Set-Cookie" ) ) > 0 { t.Errorf( "%s: %d" , name , got.Code ) }
	}
	if got := ask( made , "GET" , "/keep" , "" , nil ); got.Code != http.StatusMethodNotAllowed { t.Error( got.Code ) }
}
