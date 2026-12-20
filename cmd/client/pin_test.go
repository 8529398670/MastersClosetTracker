package main

import (
	json "encoding/json"
	http "net/http"
	httptest "net/http/httptest"
	strings "strings"
	testing "testing"
)

// A fake closet that takes the PIN 4821 for the token "id.secret", and
// counts the tries.
func pinCloset( t *testing.T ) ( server *httptest.Server ) {
	t.Helper()
	left := 2
	server = httptest.NewServer( http.HandlerFunc( func( w http.ResponseWriter , r *http.Request ) {
		var asked map[string]string
		json.NewDecoder( r.Body ).Decode( &asked )
		w.Header().Set( "Content-Type" , "application/json" )
		switch {
		case r.URL.Path != "/api/client/enroll" || asked[ "token" ] != "id.secret" || left == 0:
			w.WriteHeader( http.StatusForbidden )
			w.Write( []byte( `{"error":"spent"}` ) )
		case asked[ "pin" ] == "4821":
			http.SetCookie( w , &http.Cookie{ Name: "session" , Value: "signed-in" , MaxAge: 3600 } )
			w.Write( []byte( `{"ok":true}` ) )
		default:
			left--
			w.WriteHeader( http.StatusForbidden )
			if left == 0 { w.Write( []byte( `{"error":"spent"}` ) ); return }
			json.NewEncoder( w ).Encode( map[string]any{ "error": "wrong" , "tries_left": left } )
		}
	} ) )
	t.Cleanup( server.Close )
	return
}

func pinHelper( t *testing.T ) ( made *helper ) {
	t.Helper()
	closet := pinCloset( t )
	made , _ , _ = testHelper( t , closet )
	made.closet = closet.URL
	made.jar = openSession( made.folder )
	made.settings.Enroll = "id.secret"
	made.settings.admit( "let-in" )
	return
}

func TestEveryPageAsksForThePinUntilItIsTyped( t *testing.T ) {
	helper := pinHelper( t )
	for _ , path := range []string{ "/" , "/check-in" , "/users" } {
		answer := helper.try( call{ method: http.MethodGet , path: path , cookie: "let-in" } )
		if answer.Code != http.StatusOK || strings.Contains( answer.Body.String() , `id="pin"` ) == false { t.Fatalf( "%s: %d %s" , path , answer.Code , answer.Body ) }
	}
	if answer := helper.try( call{ method: http.MethodGet , path: "/api/me" , cookie: "let-in" } ); answer.Code != http.StatusForbidden { t.Fatalf( "an API call went through: %d" , answer.Code ) }
	// A browser that was not let in gets nothing, PIN or not.
	if answer := helper.try( call{ method: http.MethodPost , path: "/local/pin" , origin: self , kind: "application/json" , body: `{"pin":"4821"}` } ); answer.Code != http.StatusForbidden { t.Fatalf( "a stranger: %d" , answer.Code ) }

	wrong := helper.try( call{ method: http.MethodPost , path: "/local/pin" , origin: self , cookie: "let-in" , kind: "application/json" , body: `{"pin":"0000"}` } )
	if wrong.Code != http.StatusForbidden || strings.Contains( wrong.Body.String() , "1 try left" ) == false || helper.pending() == "" { t.Fatalf( "wrong: %d %s" , wrong.Code , wrong.Body ) }

	right := helper.try( call{ method: http.MethodPost , path: "/local/pin" , origin: self , cookie: "let-in" , kind: "application/json" , body: `{"pin":"4821"}` } )
	if right.Code != http.StatusOK || helper.pending() != "" { t.Fatalf( "right: %d %s" , right.Code , right.Body ) }
	if kept , _ := readSettings( helper.folder ); kept.Enroll != "" { t.Fatalf( "the token is still kept: %+v" , kept ) }
	request , _ := http.NewRequest( http.MethodGet , "http://x/" , nil )
	helper.jar.attach( request )
	if cookie , err := request.Cookie( "session" ); err != nil || cookie.Value != "signed-in" { t.Fatalf( "not signed in: %v" , err ) }
	if answer := helper.try( call{ method: http.MethodGet , path: "/" , cookie: "let-in" } ); strings.Contains( answer.Body.String() , `id="pin"` ) { t.Fatal( "still asks for the PIN" ) }
}

func TestASpentTokenIsDropped( t *testing.T ) {
	helper := pinHelper( t )
	helper.try( call{ method: http.MethodPost , path: "/local/pin" , origin: self , cookie: "let-in" , kind: "application/json" , body: `{"pin":"0000"}` } )
	last := helper.try( call{ method: http.MethodPost , path: "/local/pin" , origin: self , cookie: "let-in" , kind: "application/json" , body: `{"pin":"1111"}` } )
	if last.Code != http.StatusForbidden || strings.Contains( last.Body.String() , `"gone":true` ) == false || helper.pending() != "" { t.Fatalf( "%d %s" , last.Code , last.Body ) }
}
