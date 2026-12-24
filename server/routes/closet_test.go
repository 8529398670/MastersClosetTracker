package routes

import (
	bytes "bytes"
	rand "crypto/rand"
	base64 "encoding/base64"
	json "encoding/json"
	fmt "fmt"
	http "net/http"
	strings "strings"
	testing "testing"
	time "time"

	fiber "github.com/gofiber/fiber/v3"

	db "github.com/8529398670/MastersClosetTracker/server/db"
	models "github.com/8529398670/MastersClosetTracker/server/models"
)

// testCloset stands in for a browser: lockboxes and sealed records of the
// right shape, with random bytes where the ciphertext goes.
type testCloset struct {
	locks map[string]string
	ids   map[string][]byte
}

func randomBytes( size int ) ( raw []byte ) {
	raw = make( []byte , size )
	rand.Read( raw )
	return
}

func newTestCloset() ( closet *testCloset ) {
	closet = &testCloset{ locks: map[string]string{} , ids: map[string][]byte{} }
	root := randomBytes( 16 )
	for _ , collection := range models.ClosetCollections {
		closet.ids[ collection ] = randomBytes( 16 )
		box , _ := json.Marshal( map[string]any{
			"parent": "closet" , "by": root , "key_id": closet.ids[ collection ] , "epoch": 1 ,
			"nonce_r": randomBytes( 24 ) , "read": randomBytes( 80 ) , "nonce_w": randomBytes( 24 ) , "write": randomBytes( 48 ) , "sig": randomBytes( 64 ) ,
		} )
		closet.locks[ collection ] = string( box )
	}
	return
}

func ( closet *testCloset ) seal( collection string , size int ) ( body string ) {
	raw := append( []byte{ 0x02 } , closet.ids[ collection ]... )
	return base64.StdEncoding.EncodeToString( append( raw , randomBytes( 24 + 16 + 64 + size )... ) )
}

func closetFixture( t *testing.T ) ( fixture *authFixture , closet *testCloset ) {
	t.Helper()
	fixture , closet = newAuthFixture( t ) , newTestCloset()
	if _ , err := models.CreateCloset( fixture.store , closet.locks ); err != nil { t.Fatal( err ) }
	return
}

func ( closet *testCloset ) set( collection string , id string , version int ) ( result fiber.Map ) {
	return fiber.Map{ "op": "set" , "collection": collection , "id": id , "if_version": version , "body": closet.seal( collection , 40 ) }
}

func remove( collection string , id string , version any ) ( result fiber.Map ) {
	result = fiber.Map{ "op": "delete" , "collection": collection , "id": id }
	if version != nil { result[ "if_version" ] = version }
	return
}

func batch( t *testing.T , client *browser , ops ...fiber.Map ) ( status int , reply map[string]any ) {
	t.Helper()
	return send( t , client , "/api/closet/docs/batch" , fiber.Map{ "ops": ops } )
}

func result( reply map[string]any , index int ) ( row map[string]any ) {
	rows , _ := reply[ "results" ].( []any )
	if index < len( rows ) { row , _ = rows[ index ].( map[string]any ) }
	return
}

func versionOf( reply map[string]any , index int ) ( version int ) {
	doc , _ := result( reply , index )[ "doc" ].( map[string]any )
	number , _ := doc[ "version" ].( float64 )
	return int( number )
}

func statuses( reply map[string]any ) ( list string ) {
	rows , _ := reply[ "results" ].( []any )
	for index := range rows { list += fmt.Sprint( " " , result( reply , index )[ "status" ] ) }
	return strings.TrimSpace( list )
}

// feedPage is the ids in one page of the feed, a delete marked with a dash.
func feedPage( t *testing.T , client *browser , since int , more string ) ( status int , ids string , reply map[string]any ) {
	t.Helper()
	status , reply = client.do( t , http.MethodGet , fmt.Sprintf( "/api/closet/changes?since=%d%s" , since , more ) , nil )
	rows , _ := reply[ "changes" ].( []any )
	for _ , each := range rows {
		row := each.( map[string]any )
		if row[ "deleted" ] == true { ids += "-" }
		ids += row[ "id" ].( string ) + " "
	}
	ids = strings.TrimSpace( ids )
	return
}

func closetGet( t *testing.T , client *browser , path string , headers map[string]string ) ( status int , text string ) {
	t.Helper()
	request , _ := http.NewRequest( http.MethodGet , path , nil )
	request.Header.Set( "Cookie" , client.cookie )
	for name , value := range headers { request.Header.Set( name , value ) }
	response , err := client.fixture.app.Test( request )
	if err != nil { t.Fatal( err ) }
	raw := new( bytes.Buffer )
	raw.ReadFrom( response.Body )
	return response.StatusCode , raw.String()
}

// TestClosetRoles: a viewer reads, a user also writes, only an admin deletes
// a family or a visit or touches a setting, and one refused op leaves the rest
// of a queue moving.
func TestClosetRoles( t *testing.T ) {
	fixture , closet := closetFixture( t )
	viewer_account , _ := models.CreateUser( fixture.store , "Vera" , models.RoleViewer )
	admin_account , _ := models.CreateUser( fixture.store , "Ada" , models.RoleAdmin )
	viewer , user , admin := fixture.signIn( t , viewer_account.ID ) , fixture.signIn( t , fixture.alice.ID ) , fixture.signIn( t , admin_account.ID )

	_ , reply := batch( t , admin , closet.set( "clients" , "b" , 0 ) , closet.set( "visits" , "c" , 0 ) , closet.set( "settings" , "d" , 0 ) )
	if statuses( reply ) != "200 200 200" { t.Fatalf( "an admin's batch: %v" , reply ) }

	for name , client := range map[string]*browser{ "viewer": viewer , "user": user , "admin": admin } {
		for _ , path := range []string{ "/api/closet/collections" , "/api/closet/changes?since=0&limit=5&include_body=true" , "/api/closet/collections/clients/docs?include_body=true" , "/api/closet/status" } {
			if status , reply := client.do( t , http.MethodGet , path , nil ); status != 200 { t.Errorf( "%s GET %s: %d %v" , name , path , status , reply ) }
		}
	}
	if status , _ := batch( t , viewer , closet.set( "clients" , "a" , 0 ) ); status != 403 { t.Errorf( "a viewer wrote: %d" , status ) }

	mixed := []fiber.Map{ closet.set( "clients" , "a" , 0 ) , remove( "clients" , "b" , nil ) , remove( "visits" , "c" , nil ) , remove( "settings" , "d" , nil ) , { "op": "set" , "collection": "elsewhere" , "id": "e" , "if_version": 0 , "body": closet.seal( "clients" , 1 ) } }
	status , reply := send( t , user , "/api/closet/docs/batch" , fiber.Map{ "atomic": true , "ops": mixed } )
	if status != 409 || reply[ "error" ] != "batch_refused" || statuses( reply ) != "424 403 403 403 403" { t.Errorf( "an atomic batch: %d %v" , status , reply ) }
	if _ , ids , _ := feedPage( t , user , 3 , "" ); ids != "" { t.Errorf( "a refused atomic batch wrote %q" , ids ) }
	if status , reply = batch( t , user , mixed... ); status != 200 || statuses( reply ) != "200 403 403 403 403" { t.Errorf( "a user's mixed batch: %d %v" , status , reply ) }
	if _ , reply = batch( t , user , closet.set( "settings" , "new" , 0 ) , closet.set( "settings" , "d" , 1 ) ); statuses( reply ) != "403 403" || result( reply , 0 )[ "error" ] != "admin_only" { t.Errorf( "a user changed a setting: %v" , reply ) }
	if _ , reply = batch( t , user , remove( "settings" , "d" , nil ) ); statuses( reply ) != "403" || result( reply , 0 )[ "error" ] != "admin_only" { t.Errorf( "a user deleted a setting: %v" , reply ) }
	if _ , reply = batch( t , user , closet.set( "day_tallies" , "2026-01-02" , 0 ) ); statuses( reply ) != "200" { t.Errorf( "a user's day tally: %v" , reply ) }
	if _ , reply = batch( t , user , remove( "day_tallies" , "2026-01-02" , nil ) ); statuses( reply ) != "200" { t.Errorf( "a user's delete of a day tally: %v" , reply ) }
	if _ , reply = batch( t , admin , remove( "clients" , "b" , nil ) , remove( "visits" , "c" , 2 ) ); statuses( reply ) != "200 200" { t.Errorf( "an admin's deletes: %v" , reply ) }

	// The public website's settings are the owner's.
	owner_id , _ := models.OwnerID( fixture.store )
	owner := fixture.signIn( t , owner_id )
	for _ , id := range []string{ "ticket-public_url" , "website-key" } {
		if _ , reply = batch( t , admin , closet.set( "settings" , id , 0 ) , closet.set( "settings" , "other-" + id , 0 ) ); statuses( reply ) != "403 200" || result( reply , 0 )[ "error" ] != "owner_only" { t.Errorf( "another admin set %s: %v" , id , reply ) }
		if _ , reply = batch( t , owner , closet.set( "settings" , id , 0 ) ); statuses( reply ) != "200" { t.Errorf( "the owner set %s: %v" , id , reply ) }
		if _ , reply = batch( t , admin , remove( "settings" , id , nil ) ); statuses( reply ) != "403" { t.Errorf( "another admin deleted %s: %v" , id , reply ) }
	}

	without := closet.set( "clients" , "f" , 0 )
	delete( without , "if_version" )
	if _ , reply = batch( t , admin , without ); result( reply , 0 )[ "error" ] != "if_version_required" { t.Errorf( "a write with no version: %v" , reply ) }
	misspelt := closet.set( "clients" , "f" , 0 )
	misspelt[ "if_verison" ] = 1
	if status , _ = batch( t , admin , misspelt ); status != 400 { t.Errorf( "a field nobody knows: %d" , status ) }
	if status , _ = batch( t , admin , closet.set( "clients" , "f" , 0 ) , remove( "clients" , "f" , nil ) ); status != 400 { t.Errorf( "the same record twice: %d" , status ) }

	if status , _ := user.post( t , "/api/closet/docs/batch" , fiber.Map{ "ops": mixed } ); status != 403 { t.Errorf( "no csrf token: %d" , status ) }
	if status , _ := fixture.browser().do( t , http.MethodGet , "/api/closet/changes" , nil ); status != 401 { t.Errorf( "signed out: %d" , status ) }
	for _ , path := range []string{ "" , "/key" , "/key/records" , "/key/commit" } {
		if status , _ := send( t , user , "/api/admin/closet" + path , fiber.Map{ "locks": closet.locks , "key_id": "x" , "docs": []fiber.Map{ {} } } ); status != 403 { t.Errorf( "a user reached /api/admin/closet%s: %d" , path , status ) }
	}
}

// TestClosetCreate: one closet, made once, from lockboxes that fit together.
func TestClosetCreate( t *testing.T ) {
	fixture , closet := newAuthFixture( t ) , newTestCloset()
	owner := fixture.signIn( t , fixture.owner.ID )
	if status , reply := owner.do( t , http.MethodGet , "/api/closet/changes" , nil ); status != 409 || reply[ "error" ] != "closet_not_set_up" { t.Errorf( "no closet yet: %d %v" , status , reply ) }
	if _ , reply := owner.do( t , http.MethodGet , "/api/closet/status" , nil ); reply[ "ready" ] != false { t.Errorf( "status before: %v" , reply ) }

	other := newTestCloset()
	for name , locks := range map[string]map[string]string{
		"none":            {},
		"one missing":     { "clients": closet.locks[ "clients" ] , "visits": closet.locks[ "visits" ] , "settings": closet.locks[ "settings" ] },
		"two closet keys": { "clients": closet.locks[ "clients" ] , "visits": closet.locks[ "visits" ] , "settings": closet.locks[ "settings" ] , "day_tallies": other.locks[ "day_tallies" ] },
		"not lockboxes":   { "clients": "{}" , "visits": "{}" , "settings": "{}" , "day_tallies": "{}" },
	} {
		if status , reply := send( t , owner , "/api/admin/closet" , fiber.Map{ "locks": locks } ); status != 400 || reply[ "error" ] != "bad_lock" { t.Errorf( "%s: %d %v" , name , status , reply ) }
	}
	status , made := send( t , owner , "/api/admin/closet" , fiber.Map{ "locks": closet.locks } )
	if status != 201 || made[ "key_id" ] == "" { t.Fatalf( "creating it: %d %v" , status , made ) }
	if status , reply := send( t , owner , "/api/admin/closet" , fiber.Map{ "locks": other.locks } ); status != 409 || reply[ "error" ] != "closet_exists" { t.Errorf( "a second one: %d %v" , status , reply ) }
	if _ , reply := owner.do( t , http.MethodGet , "/api/closet/status" , nil ); reply[ "ready" ] != true || reply[ "key_id" ] != made[ "key_id" ] { t.Errorf( "status after: %v" , reply ) }

	// A page holding another closet key.
	if status , text := closetGet( t , owner , "/api/closet/changes" , map[string]string{ closetKeyHeader: "another" } ); status != 409 || strings.Contains( text , "closet_key_replaced" ) == false { t.Errorf( "another key: %d %s" , status , text ) }
	if status , _ := closetGet( t , owner , "/api/closet/changes" , map[string]string{ closetKeyHeader: made[ "key_id" ].( string ) } ); status != 200 { t.Errorf( "the right key: %d" , status ) }
}

// TestClosetVersions: a write is refused when the record moved on, a second
// send of one that worked is not another edit, and only a record sealed with
// this closet's keys is kept.
func TestClosetVersions( t *testing.T ) {
	fixture , closet := closetFixture( t )
	owner := fixture.signIn( t , fixture.owner.ID )
	first := closet.set( "clients" , "a" , 0 )
	_ , reply := batch( t , owner , first )
	at := versionOf( reply , 0 )
	if _ , reply = batch( t , owner , first ); result( reply , 0 )[ "repeated" ] != true || versionOf( reply , 0 ) != at { t.Errorf( "sent again: %v" , reply ) }
	_ , reply = batch( t , owner , closet.set( "clients" , "a" , 0 ) )
	if row := result( reply , 0 ); row[ "error" ] != "version_conflict" || row[ "live" ] != true || int( row[ "current_version" ].( float64 ) ) != at { t.Errorf( "made twice: %v" , reply ) }
	if _ , reply = batch( t , owner , closet.set( "clients" , "a" , at ) ); versionOf( reply , 0 ) != at + 1 { t.Errorf( "an edit: %v" , reply ) }
	if _ , reply = batch( t , owner , remove( "clients" , "a" , at ) ); result( reply , 0 )[ "error" ] != "version_conflict" { t.Errorf( "a delete of an older version: %v" , reply ) }
	for range 2 {
		if _ , reply = batch( t , owner , remove( "clients" , "a" , at + 1 ) ); statuses( reply ) != "200" || versionOf( reply , 0 ) != at + 2 { t.Errorf( "a delete, twice: %v" , reply ) }
	}
	if _ , reply = batch( t , owner , closet.set( "clients" , "a" , at + 2 ) ); result( reply , 0 )[ "error" ] != "version_conflict" { t.Errorf( "an edit of a deleted record: %v" , reply ) }
	if _ , reply = batch( t , owner , closet.set( "clients" , "a" , 0 ) ); versionOf( reply , 0 ) != at + 3 { t.Errorf( "made again: %v" , reply ) }

	plain := closet.set( "clients" , "x" , 0 )
	plain[ "body" ] = base64.StdEncoding.EncodeToString( []byte( strings.Repeat( "Fern Quill " , 20 ) ) )
	foreign := newTestCloset().set( "clients" , "y" , 0 )
	swapped := closet.set( "clients" , "z" , 0 )
	swapped[ "body" ] = closet.seal( "visits" , 40 )
	_ , reply = batch( t , owner , plain , foreign , swapped )
	if statuses( reply ) != "400 409 409" || result( reply , 1 )[ "error" ] != "stale_key" { t.Errorf( "records this closet did not seal: %v" , reply ) }
	large := fiber.Map{ "op": "set" , "collection": "clients" , "id": "big" , "if_version": 0 , "body": closet.seal( "clients" , models.ClosetMaxDocBytes ) }
	if _ , reply = batch( t , owner , large ); statuses( reply ) != "413" { t.Errorf( "too large: %v" , reply ) }

	found := fiber.Map{ "docs": []fiber.Map{ { "collection": "clients" , "id": "a" } , { "collection": "clients" , "id": "none" } } }
	_ , reply = send( t , owner , "/api/closet/docs/get" , found )
	rows , _ := reply[ "docs" ].( []any )
	if len( rows ) != 2 || rows[ 0 ].( map[string]any )[ "doc" ] == nil || rows[ 1 ].( map[string]any )[ "doc" ] != nil { t.Errorf( "read by id: %v" , reply ) }
}

// TestClosetFeed: every change once and in order, in pages; and what a laptop
// is told after a purge, and after the numbers went back.
func TestClosetFeed( t *testing.T ) {
	fixture , closet := closetFixture( t )
	owner := fixture.signIn( t , fixture.owner.ID )
	batch( t , owner , closet.set( "clients" , "a" , 0 ) , closet.set( "visits" , "b" , 0 ) , closet.set( "clients" , "c" , 0 ) )
	batch( t , owner , closet.set( "clients" , "a" , 1 ) , remove( "visits" , "b" , 2 ) )
	_ , ids , reply := feedPage( t , owner , 0 , "" )
	if ids != "c a -b" || reply[ "more" ] != false || reply[ "next_since" ] != float64( 5 ) { t.Errorf( "all of it: %q %v" , ids , reply ) }
	feed , _ := reply[ "feed" ].( string )
	if _ , ids , reply = feedPage( t , owner , 0 , "&limit=2" ); ids != "c a" || reply[ "more" ] != true { t.Errorf( "a page: %q %v" , ids , reply ) }
	if _ , ids , _ = feedPage( t , owner , 4 , "" ); ids != "-b" { t.Errorf( "the rest: %q" , ids ) }
	if status , _ , _ := feedPage( t , owner , 99 , "" ); status != 410 { t.Errorf( "ahead of the server: %d" , status ) }
	_ , reply = owner.do( t , http.MethodGet , "/api/closet/collections/clients/docs?limit=1" , nil )
	if reply[ "total" ] != float64( 2 ) || reply[ "next" ] != float64( 1 ) { t.Errorf( "a page of a list: %v" , reply ) }

	if removed , err := models.PurgeCloset( fixture.store , time.Now().Add( models.ClosetTombstoneAge / 2 ) ); err != nil || removed != 0 { t.Errorf( "purged early: %d %v" , removed , err ) }
	if removed , err := models.PurgeCloset( fixture.store , time.Now().Add( models.ClosetTombstoneAge + time.Hour ) ); err != nil || removed != 1 { t.Errorf( "purged: %d %v" , removed , err ) }
	if status , _ , _ := feedPage( t , owner , 3 , "" ); status != 410 { t.Errorf( "a laptop that missed the delete: %d" , status ) }
	if status , ids , _ := feedPage( t , owner , 5 , "" ); status != 200 || ids != "" { t.Errorf( "one that heard it: %d %q" , status , ids ) }
	if _ , ids , _ := feedPage( t , owner , 0 , "" ); ids != "c a" { t.Errorf( "from the start: %q" , ids ) }
	// A record made again never has a version the deleted one had.
	if _ , reply = batch( t , owner , closet.set( "visits" , "b" , 0 ) ); versionOf( reply , 0 ) != 6 { t.Errorf( "made again after a purge: %v" , reply ) }

	if err := models.FreshClosetFeed( fixture.store ); err != nil { t.Fatal( err ) }
	if _ , _ , reply = feedPage( t , owner , 0 , "" ); reply[ "feed" ] == feed || reply[ "feed" ] == "" { t.Error( "the feed kept its id" ) }
	status , reply := send( t , owner , "/api/closet/docs/batch" , fiber.Map{ "if_feed": feed , "ops": []fiber.Map{ closet.set( "clients" , "d" , 0 ) } } )
	if status != 409 || reply[ "error" ] != "feed_changed" { t.Errorf( "a write made against the old feed: %d %v" , status , reply ) }
}

// TestClosetKeyReplaced: nothing changes until every record as it is now was
// sealed again, and afterwards nothing from the old key is left or taken.
func TestClosetKeyReplaced( t *testing.T ) {
	fixture , old := closetFixture( t )
	owner := fixture.signIn( t , fixture.owner.ID )
	batch( t , owner , old.set( "clients" , "a" , 0 ) , old.set( "visits" , "b" , 0 ) )
	_ , before := owner.do( t , http.MethodGet , "/api/closet/status" , nil )

	fresh := newTestCloset()
	if status , _ := send( t , owner , "/api/admin/closet/key" , fiber.Map{ "locks": old.locks } ); status != 400 { t.Errorf( "the same key again: %d" , status ) }
	_ , reply := send( t , owner , "/api/admin/closet/key" , fiber.Map{ "locks": fresh.locks } )
	key_id := reply[ "key_id" ]
	stage := func( closet *testCloset , collection string , id string , version int ) ( status int , reply map[string]any ) {
		return send( t , owner , "/api/admin/closet/key/records" , fiber.Map{ "key_id": key_id , "docs": []fiber.Map{ { "collection": collection , "id": id , "version": version , "body": closet.seal( collection , 40 ) } } } )
	}
	commit := func() ( done bool , missing string ) {
		_ , reply := send( t , owner , "/api/admin/closet/key/commit" , fiber.Map{ "key_id": key_id } )
		done , _ = reply[ "done" ].( bool )
		rows , _ := reply[ "missing" ].( []any )
		for _ , row := range rows { missing += row.( map[string]any )[ "id" ].( string ) + " " }
		return
	}
	if status , reply := stage( old , "clients" , "a" , 1 ); status != 409 || reply[ "error" ] != "stale_key" { t.Errorf( "sealed with the old key: %d %v" , status , reply ) }
	stage( fresh , "clients" , "a" , 1 )
	if done , missing := commit(); done || missing != "b " { t.Errorf( "one left: %v %q" , done , missing ) }
	stage( fresh , "visits" , "b" , 2 )

	// Another laptop saves one and adds one, with the old key, meanwhile.
	if _ , reply := batch( t , owner , old.set( "clients" , "a" , 1 ) , old.set( "clients" , "c" , 0 ) ); statuses( reply ) != "200 200" { t.Fatalf( "working on meanwhile: %v" , reply ) }
	if done , missing := commit(); done || missing != "a c " { t.Errorf( "changed since: %v %q" , done , missing ) }
	if _ , reply := owner.do( t , http.MethodGet , "/api/closet/status" , nil ); reply[ "key_id" ] != before[ "key_id" ] { t.Error( "the key changed before everything was sealed" ) }
	stage( fresh , "clients" , "a" , 2 )
	stage( fresh , "clients" , "c" , 4 )
	if done , missing := commit(); done == false { t.Fatalf( "all there: %q" , missing ) }

	if _ , text := closetGet( t , owner , "/api/closet/changes" , map[string]string{ closetKeyHeader: before[ "key_id" ].( string ) } ); strings.Contains( text , "closet_key_replaced" ) == false { t.Errorf( "a page with the old key: %s" , text ) }
	if _ , reply := batch( t , owner , old.set( "clients" , "d" , 0 ) ); result( reply , 0 )[ "error" ] != "stale_key" { t.Errorf( "a write with the old key: %v" , reply ) }
	if _ , reply := batch( t , owner , fresh.set( "clients" , "a" , 2 ) ); statuses( reply ) != "200" { t.Errorf( "a write with the new one: %v" , reply ) }
	docs , _ , err := models.ClosetList( fixture.store , "clients" , 0 , 100 , 1 << 20 )
	if err != nil || len( docs ) != 2 { t.Fatalf( "%v %v" , docs , err ) }
	for _ , doc := range docs {
		raw , _ := base64.StdEncoding.DecodeString( doc.Body )
		if bytes.Equal( raw[ 1:17 ] , fresh.ids[ "clients" ] ) == false { t.Errorf( "%s is still sealed with the old key" , doc.ID ) }
	}
	if status , _ := stage( fresh , "clients" , "a" , 3 ); status != 409 { t.Errorf( "after it was finished: %d" , status ) }
	left := 0
	fixture.store.Read( func( tx *db.Tx ) error {
		return tx.Range( db.BucketClosetStaged , nil , func( _ []byte , _ func( any ) error ) ( bool , error ) { left++; return true , nil } )
	} )
	if left != 0 { t.Errorf( "%d records left waiting" , left ) }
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
