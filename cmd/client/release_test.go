package main

import (
	context "context"
	fmt "fmt"
	http "net/http"
	httptest "net/http/httptest"
	strings "strings"
	testing "testing"
)

// fakeCloset serves a release: files, the page, and /sw.js listing them.
type fakeCloset struct {
	name  string
	files map[string]string
	page  string
	// lie, when set, is served for that file in place of what is listed.
	lie   string
}

func ( closet *fakeCloset ) ServeHTTP( w http.ResponseWriter , r *http.Request ) {
	switch r.URL.Path {
	case "/sw.js":
		listed := []string{}
		for where , body := range closet.files { listed = append( listed , fmt.Sprintf( "%q:%q" , where , hashOfBytes( []byte( body ) ) ) ) }
		fmt.Fprintf( w , "const RELEASE = %q;\nconst FILES = {%s};\nconst SCREENS = [\"/\",\"/check-in\"];\nself.x = 1;\n" , closet.name , strings.Join( listed , "," ) )
	case "/":
		w.Header().Set( "X-Closet-Release" , closet.name )
		w.Header().Set( "Content-Security-Policy" , "default-src 'self'" )
		w.Header().Set( "Content-Type" , "text/html; charset=utf-8" )
		fmt.Fprint( w , closet.page )
	default:
		body , ok := closet.files[ r.URL.Path ]
		if ok == false {
			http.NotFound( w , r )
			return
		}
		if r.URL.Path == closet.lie { body += "changed" }
		if strings.HasSuffix( r.URL.Path , ".js" ) { w.Header().Set( "Content-Type" , "text/javascript" ) }
		fmt.Fprint( w , body )
	}
}

func get( kept *releases , where string ) ( answer *httptest.ResponseRecorder , found bool ) {
	answer = httptest.NewRecorder()
	found = kept.serve( answer , httptest.NewRequest( "GET" , where , nil ) )
	return
}

func TestAReleaseIsUsedOnlyWhole( t *testing.T ) {
	closet := &fakeCloset{ name: "aaaa" , files: map[string]string{ "/js/app.js": "one" , "/api/language": "{}" } , page: "<p>page one" , lie: "/js/app.js" }
	server := httptest.NewServer( closet )
	defer server.Close()
	folder := t.TempDir()
	kept := openReleases( folder , server.URL , server.Client() )
	if ready , err := kept.refresh( context.Background() ); ready || err == nil { t.Fatal( "a release with a changed file was taken" ) }
	if _ , found := get( kept , "/check-in" ); found { t.Fatal( "served half a release" ) }

	closet.lie = ""
	if ready , err := kept.refresh( context.Background() ); ready == false || err != nil { t.Fatalf( "not taken: %v" , err ) }
	answer , found := get( kept , "/check-in" )
	if found == false || answer.Body.String() != "<p>page one" || answer.Header().Get( "Content-Security-Policy" ) != "default-src 'self'" { t.Fatalf( "the page: %v %q %v" , found , answer.Body , answer.Header() ) }
	if answer , found = get( kept , "/js/app.js" ); found == false || answer.Body.String() != "one" || answer.Header().Get( "Content-Type" ) != "text/javascript" { t.Fatalf( "a file: %q %v" , answer.Body , answer.Header() ) }
	if answer , found = get( kept , "/api/language" ); found == false || answer.Body.String() != "{}" { t.Fatal( "the language, which the release lists" ) }
	if _ , found = get( kept , "/api/me" ); found { t.Fatal( "a call to the server was answered from the release" ) }
	if _ , found = get( kept , "/robots.txt" ); found { t.Fatal( "a file the release does not list was answered" ) }

	// The server goes away: the release is still here, also for a new start.
	server.Close()
	again := openReleases( folder , server.URL , server.Client() )
	if answer , found = get( again , "/users" ); found == false || answer.Body.String() != "<p>page one" { t.Fatal( "the release did not outlast the server" ) }

	// A new one replaces it, and what neither needs is let go.
	next := &fakeCloset{ name: "bbbb" , files: map[string]string{ "/js/app.js": "two" , "/api/language": "{}" } , page: "<p>page two" }
	newer := httptest.NewServer( next )
	defer newer.Close()
	again.origin = newer.URL
	if ready , err := again.refresh( context.Background() ); ready == false || err != nil { t.Fatalf( "the new release: %v" , err ) }
	if answer , _ = get( again , "/js/app.js" ); answer.Body.String() != "two" { t.Fatal( "still the old release" ) }
	if again.has( hashOfBytes( []byte( "one" ) ) ) == false { t.Error( "the release before went too soon" ) }
}
