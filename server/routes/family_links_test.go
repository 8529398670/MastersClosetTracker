package routes

import (
	context "context"
	json "encoding/json"
	net "net"
	http "net/http"
	os "os"
	filepath "path/filepath"
	strings "strings"
	testing "testing"

	fiber "github.com/gofiber/fiber/v3"

	models "github.com/8529398670/MastersClosetTracker/server/models"
	website "github.com/8529398670/MastersClosetTracker/server/website"
)

// The links on tickets, from both ends: laptops over the API, and the website
// over the socket, which answers its own calls and nothing else.
func TestFamilyLinks( t *testing.T ) {
	fixture , _ := closetFixture( t )
	viewer_account , _ := models.CreateUser( fixture.store , "Vera" , models.RoleViewer )
	viewer , user := fixture.signIn( t , viewer_account.ID ) , fixture.signIn( t , fixture.alice.ID )

	// The path of a socket is short, and t.TempDir's may not be.
	folder , err := os.MkdirTemp( "" , "mct" )
	if err != nil { t.Fatal( err ) }
	defer os.RemoveAll( folder )
	socket , told := filepath.Join( folder , "s" ) , 0
	// One left over from a crash.
	os.WriteFile( socket , nil , 0o600 )
	server , err := website.Listen( socket , fixture.store , func( string ) { told++ } )
	if err != nil { t.Fatal( err ) }
	defer server.Close()
	if info , _ := os.Stat( socket ); info.Mode().Perm() != 0o600 { t.Errorf( "the socket is open to others: %v" , info.Mode() ) }
	site := http.Client{ Transport: &http.Transport{ DialContext: func( ctx context.Context , _ string , _ string ) ( net.Conn , error ) { return ( &net.Dialer{} ).DialContext( ctx , "unix" , socket ) } } }
	call := func( method string , path string , body string ) ( status int , reply map[string]any ) {
		t.Helper()
		request , _ := http.NewRequest( method , "http://closet" + path , strings.NewReader( body ) )
		answer , call_err := site.Do( request )
		if call_err != nil { t.Fatal( call_err ) }
		defer answer.Body.Close()
		status = answer.StatusCode
		json.NewDecoder( answer.Body ).Decode( &reply )
		return
	}
	row := func() ( edit string , version float64 ) {
		t.Helper()
		status , reply := viewer.do( t , http.MethodGet , "/api/closet/links" , nil )
		rows , _ := reply[ "links" ].( []any )
		if status != 200 || len( rows ) != 1 { t.Fatalf( "the list: %d %v" , status , reply ) }
		found := rows[ 0 ].( map[string]any )
		return found[ "edit" ].( string ) , found[ "edit_version" ].( float64 )
	}

	id , mark := strings.Repeat( "a1" , 16 ) , strings.Repeat( "0f" , 12 )
	card := func( change func( fiber.Map ) ) ( body fiber.Map ) {
		each := fiber.Map{ "id": id , "card": "Q2FyZA" , "mark": mark }
		if change != nil { change( each ) }
		return fiber.Map{ "cards": []fiber.Map{ each } }
	}

	if status , _ := call( "POST" , "/links/" + id , `{"edit":"RWRpdA"}` ); status != 404 { t.Errorf( "an edit without a card: %d" , status ) }
	if status , _ := call( "GET" , "/links/" + id , "" ); status != 404 { t.Errorf( "no such link: %d" , status ) }
	if status , _ := send( t , viewer , "/api/closet/links" , card( nil ) ); status != 403 { t.Errorf( "a viewer wrote: %d" , status ) }
	for name , change := range map[string]func( fiber.Map ){
		"an id":     func( each fiber.Map ) { each[ "id" ] = "../a" },
		"plain":     func( each fiber.Map ) { each[ "card" ] = "Fern Quill" },
		"too large": func( each fiber.Map ) { each[ "card" ] = strings.Repeat( "a" , models.FamilyLinkMaxBytes + 1 ) },
		"a mark":    func( each fiber.Map ) { each[ "mark" ] = "" },
	} {
		if status , _ := send( t , user , "/api/closet/links" , card( change ) ); status != 400 { t.Errorf( "%s: %d" , name , status ) }
	}
	if status , reply := send( t , user , "/api/closet/links" , card( nil ) ); status != 200 { t.Fatalf( "a card: %d %v" , status , reply ) }
	if status , reply := call( "GET" , "/links/" + id , "" ); status != 200 || reply[ "card" ] != "Q2FyZA" || reply[ "edit" ] != "" { t.Errorf( "the card: %d %v" , status , reply ) }

	for name , body := range map[string]string{ "plain": `{"edit":"Fern Quill"}` , "not JSON": `hello` , "too large": `{"edit":"` + strings.Repeat( "a" , models.FamilyLinkMaxBytes + 1 ) + `"}` } {
		if status , _ := call( "POST" , "/links/" + id , body ); status != 400 { t.Errorf( "an edit that is %s: %d" , name , status ) }
	}
	call( "POST" , "/links/" + id , `{"edit":"T25l"}` )
	call( "POST" , "/links/" + id , `{"edit":"VHdv"}` )
	if edit , version := row(); edit != "VHdv" || version != 2 || told != 2 { t.Errorf( "two edits: %q %v, told %d" , edit , version , told ) }

	// The desk answered the first one: the second is still waiting.
	send( t , user , "/api/closet/links" , card( func( each fiber.Map ) { each[ "answers" ] = 1 } ) )
	if edit , _ := row(); edit != "VHdv" { t.Error( "an answer to an older edit dropped the newer one" ) }
	send( t , user , "/api/closet/links" , card( func( each fiber.Map ) { each[ "answers" ] = 2 } ) )
	if edit , version := row(); edit != "" || version != 2 { t.Errorf( "answered: %q %v" , edit , version ) }

	admin := fixture.signIn( t , fixture.owner.ID )
	// How the QR codes look: an admin's to say.
	look := `{"center":"icon"}`
	if status , reply := call( "GET" , "/look" , "" ); status != 200 || reply[ "look" ] != "" { t.Errorf( "no look yet: %d %v" , status , reply ) }
	if status , _ := send( t , user , "/api/closet/links" , fiber.Map{ "look": look } ); status != 403 { t.Errorf( "a user set the look: %d" , status ) }
	for name , bad := range map[string]string{ "not JSON": "hello" , "null": "null" , "a list": "[]" , "too large": `{"picture":"` + strings.Repeat( "a" , models.PassLookMaxBytes ) + `"}` } {
		if status , _ := send( t , admin , "/api/closet/links" , fiber.Map{ "look": bad } ); status != 400 { t.Errorf( "a look that is %s: %d" , name , status ) }
	}
	if status , reply := send( t , admin , "/api/closet/links" , fiber.Map{ "look": look } ); status != 200 { t.Errorf( "a look: %d %v" , status , reply ) }
	send( t , admin , "/api/closet/links" , card( nil ) )
	if status , reply := call( "GET" , "/look" , "" ); status != 200 || reply[ "look" ] != look { t.Errorf( "the look: %d %v" , status , reply ) }
	if _ , reply := viewer.do( t , http.MethodGet , "/api/closet/links" , nil ); reply[ "look" ] != look { t.Errorf( "the look for laptops: %v" , reply ) }

	for _ , each := range [][2]string{ { "POST" , "/look" } , { "GET" , "/links" } , { "GET" , "/links/" } , { "GET" , "/" } , { "GET" , "/api/health" } , { "GET" , "/api/closet/links" } , { "DELETE" , "/links/" + id } , { "PUT" , "/links/" + id } } {
		if status , _ := call( each[ 0 ] , each[ 1 ] , "" ); status != 404 && status != 405 { t.Errorf( "the socket answers %s %s: %d" , each[ 0 ] , each[ 1 ] , status ) }
	}
	send( t , user , "/api/closet/links" , fiber.Map{ "remove": []string{ id } } )
	if status , _ := call( "GET" , "/links/" + id , "" ); status != 404 { t.Errorf( "a removed link: %d" , status ) }
}
