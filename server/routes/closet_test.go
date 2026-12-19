package routes

import (
	bytes "bytes"
	json "encoding/json"
	io "io"
	http "net/http"
	httptest "net/http/httptest"
	os "os"
	strings "strings"
	sync "sync"
	testing "testing"
	time "time"

	fiber "github.com/gofiber/fiber/v3"

	models "github.com/8529398670/MastersClosetTracker/server/models"
)

const testClosetKey = "EXAMPLEIID12.keyid.secrethalf"

// fakeE2EEDB answers the few routes the relay calls, and remembers what came.
type fakeE2EEDB struct {
	*httptest.Server
	lock     sync.Mutex
	requests []string
	bodies   []string
	scope    string
	refuse   int
}

func newFakeE2EEDB( t *testing.T ) ( fake *fakeE2EEDB ) {
	fake = &fakeE2EEDB{ scope: "closet" }
	fake.Server = httptest.NewServer( http.HandlerFunc( func( w http.ResponseWriter , r *http.Request ) {
		body , _ := io.ReadAll( r.Body )
		fake.lock.Lock()
		defer fake.lock.Unlock()
		fake.requests = append( fake.requests , r.Method + " " + r.URL.RequestURI() )
		fake.bodies = append( fake.bodies , string( body ) )
		w.Header().Set( "Content-Type" , "application/json" )
		if fake.refuse != 0 || r.Header.Get( "Authorization" ) != "Bearer " + testClosetKey {
			status := fake.refuse
			if status == 0 { status = 401 }
			w.WriteHeader( status )
			w.Write( []byte( `{"error":"no"}` ) )
			return
		}
		switch r.URL.Path {
		case "/api/docs/access":
			w.Write( []byte( `{"collection":"` + fake.scope + `","write":true,"expires_at":"2028-01-01T00:00:00Z"}` ) )
		case "/api/docs/batch":
			in := struct{ Ops []map[string]any `json:"ops"` }{}
			json.Unmarshal( body , &in )
			results := []map[string]any{}
			for _ , op := range in.Ops { results = append( results , map[string]any{ "status": 200 , "id": op[ "id" ] , "collection": op[ "collection" ] } ) }
			json.NewEncoder( w ).Encode( map[string]any{ "results": results } )
		default:
			w.Write( []byte( `{"ok":true}` ) )
		}
	} ) )
	t.Cleanup( fake.Close )
	return
}

func ( fake *fakeE2EEDB ) last() ( request string , body string , count int ) {
	fake.lock.Lock()
	defer fake.lock.Unlock()
	count = len( fake.requests )
	if count > 0 { request , body = fake.requests[ count - 1 ] , fake.bodies[ count - 1 ] }
	return
}

func closetFixture( t *testing.T ) ( fixture *authFixture , fake *fakeE2EEDB ) {
	t.Helper()
	fixture = newAuthFixture( t )
	fake = newFakeE2EEDB( t )
	fixture.cfg.Closet.E2EEDBURL = fake.URL
	if _ , err := models.SaveClosetKey( fixture.store , testClosetKey , time.Time{} , fixture.owner.ID ); err != nil { t.Fatal( err ) }
	return
}

func op( kind string , collection string , id string ) ( result fiber.Map ) {
	result = fiber.Map{ "op": kind , "collection": collection , "id": id , "if_version": 1 }
	if kind == "set" { result[ "body" ] = "c2VhbGVk" }
	return
}

func statuses( reply map[string]any ) ( list []int ) {
	results , _ := reply[ "results" ].( []any )
	for _ , each := range results { list = append( list , int( each.( map[string]any )[ "status" ].( float64 ) ) ) }
	return
}

func same( a []int , b ...int ) ( ok bool ) {
	if len( a ) != len( b ) { return }
	for index := range a { if a[ index ] != b[ index ] { return } }
	ok = true
	return
}

// TestClosetRoles: a viewer reads, a user also writes, only an admin deletes
// a family or a visit, and one refused op leaves the rest of a queue moving.
func TestClosetRoles( t *testing.T ) {
	fixture , fake := closetFixture( t )
	viewer_account , err := models.CreateUser( fixture.store , "Vera" , models.RoleViewer )
	if err != nil { t.Fatal( err ) }
	admin_account , err := models.CreateUser( fixture.store , "Ada" , models.RoleAdmin )
	if err != nil { t.Fatal( err ) }
	viewer , user , admin := fixture.signIn( t , viewer_account.ID ) , fixture.signIn( t , fixture.alice.ID ) , fixture.signIn( t , admin_account.ID )

	for name , client := range map[string]*browser{ "viewer": viewer , "user": user , "admin": admin } {
		for _ , path := range []string{ "/api/closet/collections" , "/api/closet/changes?since=0&limit=5&include_body=true" , "/api/closet/collections/clients/docs" , "/api/closet/status" } {
			if status , reply := client.do( t , http.MethodGet , path , nil ); status != 200 { t.Errorf( "%s GET %s: %d %v" , name , path , status , reply ) }
		}
	}

	_ , _ , before := fake.last()
	if status , _ := send( t , viewer , "/api/closet/docs/batch" , fiber.Map{ "ops": []fiber.Map{ op( "set" , "clients" , "a" ) } } ); status != 403 { t.Errorf( "a viewer wrote: %d" , status ) }
	if _ , _ , after := fake.last(); after != before { t.Error( "a viewer's write reached E2EEDB" ) }

	mixed := []fiber.Map{ op( "set" , "clients" , "a" ) , op( "delete" , "clients" , "b" ) , op( "delete" , "visits" , "c" ) , op( "delete" , "settings" , "d" ) , op( "set" , "elsewhere" , "e" ) }
	status , reply := send( t , user , "/api/closet/docs/batch" , fiber.Map{ "ops": mixed } )
	if status != 200 || same( statuses( reply ) , 200 , 403 , 403 , 200 , 403 ) == false { t.Errorf( "a user's mixed batch: %d %v" , status , reply ) }
	_ , body , _ := fake.last()
	if strings.Contains( body , "csrf" ) || strings.Contains( body , `"b"` ) || strings.Contains( body , "elsewhere" ) { t.Errorf( "sent on: %s" , body ) }

	status , reply = send( t , user , "/api/closet/docs/batch" , fiber.Map{ "atomic": true , "ops": mixed } )
	if status != 409 || reply[ "error" ] != "batch_refused" || same( statuses( reply ) , 424 , 403 , 403 , 424 , 403 ) == false { t.Errorf( "an atomic batch: %d %v" , status , reply ) }

	status , reply = send( t , admin , "/api/closet/docs/batch" , fiber.Map{ "ops": mixed[ : 4 ] } )
	if status != 200 || same( statuses( reply ) , 200 , 200 , 200 , 200 ) == false { t.Errorf( "an admin's batch: %d %v" , status , reply ) }

	without := op( "set" , "clients" , "f" )
	delete( without , "if_version" )
	if _ , reply = send( t , admin , "/api/closet/docs/batch" , fiber.Map{ "ops": []fiber.Map{ without } } ); same( statuses( reply ) , 400 ) == false { t.Errorf( "a write with no version: %v" , reply ) }

	// A page still holding another instance's records, after the browser signed in here.
	request , _ := http.NewRequest( http.MethodGet , "/api/closet/changes" , nil )
	request.Header.Set( "Cookie" , user.cookie )
	request.Header.Set( closetScopeHeader , "AnotherOne12" )
	response , err := fixture.app.Test( request )
	if err != nil || response.StatusCode != 409 { t.Errorf( "another instance's page: %v %v" , response , err ) }

	if status , _ := user.post( t , "/api/closet/docs/batch" , fiber.Map{ "ops": mixed } ); status != 403 { t.Errorf( "no csrf token: %d" , status ) }
	if status , _ := fixture.browser().do( t , http.MethodGet , "/api/closet/changes" , nil ); status != 401 { t.Errorf( "signed out: %d" , status ) }
	if status , _ := send( t , user , "/api/admin/closet/key" , fiber.Map{ "api_key": testClosetKey } ); status != 403 { t.Errorf( "a user set the key: %d" , status ) }
}

// TestClosetKey: the key is tried before it replaces another, must be for the
// closet alone, and is in no answer and nowhere on disk in the clear.
func TestClosetKey( t *testing.T ) {
	fixture := newAuthFixture( t )
	fake := newFakeE2EEDB( t )
	owner := fixture.signIn( t , fixture.owner.ID )
	if status , reply := owner.do( t , http.MethodGet , "/api/closet/changes" , nil ); status != 409 || reply[ "error" ] != "closet_not_set_up" { t.Errorf( "no closet here: %d %v" , status , reply ) }
	fixture.cfg.Closet.E2EEDBURL = fake.URL
	if status , reply := owner.do( t , http.MethodGet , "/api/closet/changes" , nil ); status != 409 || reply[ "error" ] != "closet_not_set_up" { t.Errorf( "an instance with no key: %d %v" , status , reply ) }
	if _ , _ , count := fake.last(); count != 0 { t.Error( "an instance with no key reached E2EEDB" ) }

	if status , reply := send( t , owner , "/api/admin/closet/key" , fiber.Map{ "api_key": "wrong.key.here" } ); status != 409 || reply[ "error" ] != "closet_key_refused" { t.Errorf( "a wrong key: %d %v" , status , reply ) }
	fake.scope = ""
	if status , reply := send( t , owner , "/api/admin/closet/key" , fiber.Map{ "api_key": testClosetKey } ); status != 409 || reply[ "error" ] != "closet_key_wrong_scope" { t.Errorf( "a key to everything: %d %v" , status , reply ) }
	fake.scope = "closet"
	status , reply := send( t , owner , "/api/admin/closet/key" , fiber.Map{ "api_key": testClosetKey } )
	text , _ := json.Marshal( reply )
	if status != 200 || reply[ "ready" ] != true || strings.Contains( string( text ) , "secrethalf" ) { t.Errorf( "saving it: %d %s" , status , text ) }
	opened , err := models.OpenClosetKey( fixture.store )
	if err != nil || opened != testClosetKey { t.Errorf( "reading it back: %v" , err ) }

	copied := t.TempDir() + "/copy.db"
	if err := fixture.store.Snapshot( copied ); err != nil { t.Fatal( err ) }
	raw , _ := os.ReadFile( copied )
	if bytes.Contains( raw , []byte( "secrethalf" ) ) { t.Error( "the key is in the database in the clear" ) }

	// E2EEDB refusing the key must not look like the person being signed out.
	for _ , refusal := range []int{ 401 , 403 } {
		fake.refuse = refusal
		if status , reply := owner.do( t , http.MethodGet , "/api/closet/changes" , nil ); status != 409 || reply[ "error" ] != "closet_key_refused" { t.Errorf( "E2EEDB answered %d: %d %v" , refusal , status , reply ) }
	}
	fake.Close()
	if status , reply := owner.do( t , http.MethodGet , "/api/closet/changes" , nil ); status != 502 || reply[ "error" ] != "closet_unreachable" { t.Errorf( "E2EEDB gone: %d %v" , status , reply ) }
}

// TestClosetLaptopClears: a browser is told to delete its copy once its
// account is disabled or deleted, and never for a credential nobody knows.
func TestClosetLaptopClears( t *testing.T ) {
	fixture , _ := closetFixture( t )
	status , reply := send( t , fixture.signIn( t , fixture.alice.ID ) , "/api/closet/laptops" , fiber.Map{} )
	laptop , _ := reply[ "laptop" ].( string )
	if status != 201 || laptop == "" { t.Fatalf( "%d %v" , status , reply ) }
	must := func( credential string ) ( clear bool ) {
		status , reply := fixture.browser().post( t , "/api/closet/laptops/check" , fiber.Map{ "laptop": credential } )
		if status != 200 { t.Errorf( "check: %d %v" , status , reply ) }
		clear , _ = reply[ "clear" ].( bool )
		return
	}
	if must( laptop ) { t.Error( "cleared while the account is fine" ) }
	if err := models.SetUserDisabled( fixture.store , fixture.alice.ID , true ); err != nil { t.Fatal( err ) }
	if must( laptop ) == false { t.Error( "not cleared once disabled" ) }
	for _ , wrong := range []string{ "" , "nonsense" , laptop + "x" , laptop[ : len( laptop ) - 4 ] } {
		if must( wrong ) { t.Errorf( "cleared for %q" , wrong ) }
	}
	if _ , err := models.DeleteUser( fixture.store , fixture.alice.ID , 0 ); err != nil { t.Fatal( err ) }
	if must( laptop ) == false { t.Error( "not cleared once deleted" ) }
}
