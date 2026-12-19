// Command testcases runs the old app's rules on invented families and writes
// what they answered to testdata/rules/. The browser's JavaScript rules must
// give the same answers.
//
// It needs the old app checked out beside this repository (see go.mod). The
// output is the same on every run, so a diff means a rule or a case changed.
//
//	cd tools/testcases && go run . ../../testdata/rules
package main

import (
	bytes "bytes"
	json "encoding/json"
	fmt "fmt"
	log "log"
	rand "math/rand"
	os "os"
	filepath "path/filepath"
	sort "sort"
	time "time"
	_ "time/tzdata"

	excelize "github.com/xuri/excelize/v2"

	clients "github.com/0187773933/MastersClosetTracker/server/clients"
	closet "github.com/0187773933/MastersClosetTracker/server/closet"
	config "github.com/0187773933/MastersClosetTracker/server/config"
	db "github.com/0187773933/MastersClosetTracker/server/db"
	docs "github.com/0187773933/MastersClosetTracker/server/docs"
	export "github.com/0187773933/MastersClosetTracker/server/export"
	hlc "github.com/0187773933/MastersClosetTracker/server/hlc"
	index "github.com/0187773933/MastersClosetTracker/server/index"
	settings "github.com/0187773933/MastersClosetTracker/server/settings"
	views "github.com/0187773933/MastersClosetTracker/server/views"
	visits "github.com/0187773933/MastersClosetTracker/server/visits"
)

type object = map[string]any

// testCase is one input and the old app's answer. Function names the rule.
type testCase struct {
	Function string `json:"function"`
	Name     string `json:"name"`
	Input    any    `json:"input"`
	Want     any    `json:"want"`
}

const (
	localZip = "12345"
	testKey  = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"
)

var (
	newYork = location( "America/New_York" )
	clockAt = time.Date( 2026 , 6 , 27 , 15 , 0 , 0 , 0 , time.UTC )
	outDir  string
)

func main() {
	if len( os.Args ) != 2 {
		log.Fatal( "usage: testcases <output folder>" )
	}
	outDir = os.Args[ 1 ]
	write( "text" , textCases() )
	write( "records" , recordCases() )
	write( "visits" , visitCases() )
	write( "settings" , settingCases() )
	write( "closet" , closetCases() )
}

func check( err error ) {
	if err != nil { log.Panic( err ) }
}

func location( name string ) ( result *time.Location ) {
	result , err := time.LoadLocation( name )
	check( err )
	return
}

func write( name string , cases []testCase ) {
	var out bytes.Buffer
	encoder := json.NewEncoder( &out )
	encoder.SetEscapeHTML( false )
	encoder.SetIndent( "" , " " )
	check( encoder.Encode( object{ "generated_by": "tools/testcases" , "cases": cases } ) )
	check( os.WriteFile( filepath.Join( outDir , name+".json" ) , out.Bytes() , 0o644 ) )
	fmt.Printf( "%s: %d cases\n" , name , len( cases ) )
}

// clone is a deep copy, so a rule that edits its input cannot change the case.
func clone( client clients.Client ) ( result clients.Client ) {
	raw , err := json.Marshal( client )
	check( err )
	check( json.Unmarshal( raw , &result ) )
	return
}

// ---------------------------------------------------------------------------
// text and codes
// ---------------------------------------------------------------------------

func textCases() ( cases []testCase ) {
	for _ , text := range []string{ "" , "José" , "ZOË" , "Nguyễn" , "Łukasz" , "Straße" , "İpek" , "O'Brien" , "李雷" , "أحمد" , "ÅSA" , "e\u0301" } {
		cases = append( cases , testCase{ "fold" , text , text , clients.Fold( text ) } )
	}
	for _ , pair := range [][ 2 ]string{ { "" , "" } , { "" , "abc" } , { "ana" , "ana" } , { "pearson" , "pearsen" } , { "maria" , "mariah" } , { "ab" , "ba" } , { "josé" , "jose" } , { "李雷" , "李梅" } , { "kitten" , "sitting" } } {
		cases = append( cases , testCase{ "levenshtein" , pair[ 0 ] + "/" + pair[ 1 ] , pair , clients.Levenshtein( pair[ 0 ] , pair[ 1 ] ) } )
	}
	for _ , name := range [][ 3 ]string{ { "ana" , "" , "LOPEZ" } , { "  mary   ann " , "j" , "o'brien" } , { "JEAN-LUC" , "" , "de la cruz" } , { "josé" , "ángel" , "núñez" } , { "" , "" , "solo" } , { "李" , "" , "雷" } , { "mcdonald" , "" , "van-dyke smith" } , { "d'angelo" , "" , "st. john" } } {
		client := clients.Client{ Identity: clients.Person{ FirstName: name[ 0 ] , MiddleName: name[ 1 ] , LastName: name[ 2 ] } }
		clients.Normalize( &client )
		cases = append( cases , testCase{ "names" , name[ 0 ] + " " + name[ 2 ] , name , object{
			"first": client.Identity.FirstName , "middle": client.Identity.MiddleName , "last": client.Identity.LastName ,
			"name": client.Name() , "username": client.Username() , "search_tokens": client.SearchTokens() ,
		} } )
	}
	for _ , id := range []string{ "family-1" , "family-2" , "00000000-0000-4000-8000-000000000001" } {
		first := clients.DerivedBarcode( id , func( string ) bool { return false } )
		cases = append( cases , testCase{ "derived_barcode" , id , object{ "id": id , "taken": []string{} } , first } )
		second := clients.DerivedBarcode( id , func( barcode string ) bool { return barcode == first } )
		cases = append( cases , testCase{ "derived_barcode" , id + " taken once" , object{ "id": id , "taken": []string{ first } } , second } )
	}
	for _ , day := range []string{ "2026-06-27" , "2024-02-29" , "2026-01-01" , "not a day" , "" } {
		cases = append( cases , testCase{ "day_label" , day , day , views.DayLabel( day ) } )
	}
	for _ , text := range []string{ "27JUN2026" , "27Jun2026" , " 2026-06-27 " , "31FEB2026" , "1JUN2026" , "june" , "" } {
		day , ok := views.ParseDay( text )
		cases = append( cases , testCase{ "parse_day" , text , text , object{ "day": day , "ok": ok } } )
	}
	return
}

// ---------------------------------------------------------------------------
// one family's record
// ---------------------------------------------------------------------------

func person( first string , last string , age int ) clients.Person {
	return clients.Person{ FirstName: first , LastName: last , Age: age }
}

func members( count int ) ( result []clients.Person ) {
	for number := 1; number <= count; number++ {
		result = append( result , person( fmt.Sprintf( "Child%d" , number ) , "Sample" , number ) )
	}
	return
}

func recordCases() ( cases []testCase ) {
	for _ , item := range []struct {
		name  string
		input clients.Client
	}{
		{ "empty" , clients.Client{} } ,
		{ "spaces and case" , clients.Client{ EmailAddress: " ana@example.com " , PhoneNumber: " 555-0100 " , Language: " ES " , Identity: clients.Person{ FirstName: " ana  maria " , LastName: "LOPEZ" , Address: clients.Address{ ZipCode: " 12345 " } } } } ,
		{ "barcodes trimmed and deduplicated" , clients.Client{ Barcodes: []string{ " 100 " , "" , "100" , "200" , "200 " } } } ,
		{ "size raised to the people listed" , clients.Client{ FamilySize: 1 , FamilyMembers: members( 3 ) } } ,
		{ "larger size kept" , clients.Client{ FamilySize: 9 , FamilyMembers: members( 3 ) } } ,
	} {
		output := clone( item.input )
		clients.Normalize( &output )
		cases = append( cases , testCase{ "normalize" , item.name , item.input , output } )
	}
	for _ , item := range [][ 3 ]int{ { 12 , 0 , 0 } , { 12 , 10 , 0 } , { 9 , 10 , 0 } , { 12 , 10 , 12 } , { 14 , 10 , 12 } , { 3 , 1 , 0 } , { 0 , 5 , 0 } } {
		input := clients.Client{ FamilyMembers: members( item[ 0 ] ) , FamilySize: item[ 0 ] + 1 }
		output := clone( input )
		clients.ClampFamily( &output , item[ 1 ] , item[ 2 ] )
		cases = append( cases , testCase{ "clamp_family" , fmt.Sprintf( "members %d, max %d, existing %d" , item[ 0 ] , item[ 1 ] , item[ 2 ] ) ,
			object{ "client": input , "max": item[ 1 ] , "existing_size": item[ 2 ] } , object{ "members": len( output.FamilyMembers ) , "family_size": output.FamilySize } } )
	}
	for _ , item := range []struct{ zip , setting string; verified bool }{ { localZip , localZip , false } , { "99999" , localZip , false } , { "99999" , localZip , true } , { "" , "" , false } , { "12345-6789" , localZip , false } } {
		client := clients.Client{ Verified: item.verified , Identity: clients.Person{ Address: clients.Address{ ZipCode: item.zip } } }
		clients.AutoVerify( &client , item.setting )
		cases = append( cases , testCase{ "auto_verify" , fmt.Sprintf( "%q against %q, verified %v" , item.zip , item.setting , item.verified ) , object{ "zipcode": item.zip , "setting": item.setting , "verified": item.verified } , client.Verified } )
	}
	for _ , item := range []struct{ name , raw string }{
		{ "unknown keys kept, derived keys dropped" , `{"identity":{"first_name":"Ana"},"favorite_color":"blue","balance":{"shoes":1},"check_ins":[1],"uuid":"x"}` } ,
		{ "spanish flag becomes a language" , `{"identity":{"first_name":"Ana"},"spanish":true}` } ,
		{ "language beats the spanish flag" , `{"identity":{"first_name":"Ana"},"language":"fr","spanish":true}` } ,
	} {
		var client clients.Client
		check( json.Unmarshal( []byte( item.raw ) , &client ) )
		cases = append( cases , testCase{ "stored_record" , item.name , json.RawMessage( item.raw ) , client } )
	}
	early , now := time.Date( 2025 , 3 , 1 , 12 , 0 , 0 , 0 , time.UTC ) , clockAt
	previous := clients.Client{ Barcodes: []string{ "100" , "200" , "300" } , BarcodeAssigned: map[string]time.Time{ "100": early } }
	for _ , item := range []struct{ name string; previous *clients.Client; barcodes []string }{
		{ "new record" , nil , []string{ "100" } } ,
		{ "dated, undated, new and removed" , &previous , []string{ "100" , "200" , "400" } } ,
	} {
		client := clients.Client{ Barcodes: item.barcodes }
		clients.StampBarcodes( &client , item.previous , now )
		cases = append( cases , testCase{ "stamp_barcodes" , item.name , object{ "barcodes": item.barcodes , "previous": item.previous , "now": now } , client.BarcodeAssigned } )
	}
	base := clients.Client{ EmailAddress: "ana@example.com" , PhoneNumber: "555-0100" , Barcodes: []string{ "100" } , Identity: clients.Person{ FirstName: "Ana" , LastName: "López" ,
		Address: clients.Address{ StreetNumber: "12" , StreetName: "Oak St" } , DateOfBirth: clients.DateOfBirth{ Month: "May" , Day: 2 , Year: 1980 } } }
	for _ , item := range []struct{ name string; change func( client *clients.Client ) }{
		{ "identical" , func( *clients.Client ) {} } ,
		{ "accent only" , func( client *clients.Client ) { client.Identity.LastName = "Lopez" } } ,
		{ "two edits" , func( client *clients.Client ) { client.Identity.LastName = "Lopesz" } } ,
		{ "three edits" , func( client *clients.Client ) { client.Identity.LastName = "Lopeszzz" } } ,
		{ "nothing in common" , func( client *clients.Client ) { *client = clients.Client{ Identity: person( "Robert" , "Featherstone" , 0 ) } } } ,
		{ "barcode only" , func( client *clients.Client ) { *client = clients.Client{ Barcodes: []string{ "900" , "100" } } } } ,
		{ "both empty fields" , func( client *clients.Client ) { *client = clients.Client{} } } ,
		{ "birthday month case differs" , func( client *clients.Client ) { client.Identity.DateOfBirth.Month = "may" } } ,
	} {
		other := clone( base )
		item.change( &other )
		for _ , threshold := range []int{ 0 , 3 } {
			cases = append( cases , testCase{ "compare" , fmt.Sprintf( "%s, threshold %d" , item.name , threshold ) , object{ "a": base , "b": other , "threshold": threshold } , clients.Compare( &base , &other , threshold ) } )
		}
	}
	return
}

// ---------------------------------------------------------------------------
// visits: days, cooloff, balance, tickets, totals
// ---------------------------------------------------------------------------

func visitAt( id string , client_id string , at time.Time , kind string , shopping_for int , zone *time.Location ) ( entry visits.Entry ) {
	request := visits.ShoppingRequest{ ShoppingFor: shopping_for , ClothingPerPerson: 6 , PantsLimit: 3 , ShoesLimit: 1 , AccessoriesLimit: 2 , SeasonalLimit: 1 }
	entry = visits.Entry{ ID: id , Visit: visits.NewShoppingVisit( client_id , "Sample Family" , request , "9000000001" , at , zone , "front-desk" ) }
	entry.Visit.Kind = kind
	return
}

func visitCases() ( cases []testCase ) {
	utc := func( text string ) ( at time.Time ) {
		at , err := time.Parse( time.RFC3339 , text )
		check( err )
		return
	}
	// Midnight, both daylight-saving changes, and zones ahead and behind.
	for _ , text := range []string{ "2026-06-27T03:59:59Z" , "2026-06-27T04:00:00Z" , "2026-03-08T04:59:59Z" , "2026-03-08T05:00:00Z" , "2026-11-01T03:59:59Z" , "2026-11-01T04:00:00Z" , "2027-01-01T04:59:59Z" } {
		for _ , zone := range []string{ "America/New_York" , "America/Los_Angeles" , "UTC" , "Asia/Tokyo" } {
			cases = append( cases , testCase{ "day_key" , text + " " + zone , object{ "at": text , "time_zone": zone } , visits.DayKey( utc( text ) , location( zone ) ) } )
		}
	}
	allowance := settings.Balance{ General: settings.BalanceGeneral{ Total: 6 , Tops: 6 , Bottoms: 3 , Dresses: 1 } , Shoes: 1 , Seasonals: 1 , Accessories: 2 }
	last := visitAt( "B" , "family-1" , utc( "2026-05-28T20:00:00Z" ) , visits.KindNormal , 2 , newYork )
	older := visitAt( "A" , "family-1" , utc( "2026-02-20T15:00:00Z" ) , visits.KindForced , 3 , newYork )
	denied := visitAt( "C" , "family-1" , utc( "2026-06-10T15:00:00Z" ) , visits.KindDenied , 2 , newYork )
	tied := visitAt( "D" , "family-1" , utc( "2026-05-28T20:00:00Z" ) , visits.KindNormal , 1 , newYork )
	bad_day := visitAt( "E" , "family-1" , utc( "2026-06-20T15:00:00Z" ) , visits.KindNormal , 1 , newYork )
	bad_day.Visit.Day = "unknown"
	before_change := visitAt( "F" , "family-1" , utc( "2026-10-20T15:00:00Z" ) , visits.KindNormal , 2 , newYork )
	histories := []struct{ name string; entries []visits.Entry }{
		{ "never" , nil } , { "one" , []visits.Entry{ last } } , { "older and newer" , []visits.Entry{ last , older } } ,
		{ "denied is ignored" , []visits.Entry{ last , denied } } , { "only denied" , []visits.Entry{ denied } } ,
		{ "same moment" , []visits.Entry{ tied , last } } , { "unreadable day" , []visits.Entry{ bad_day } } ,
		{ "across the autumn clock change" , []visits.Entry{ before_change } } ,
	}
	moments := []string{ "2026-05-28T21:00:00Z" , "2026-06-26T15:00:00Z" , "2026-06-27T03:59:59Z" , "2026-06-27T04:00:00Z" , "2026-07-19T15:00:00Z" , "2026-11-19T03:59:59Z" , "2026-11-19T04:00:00Z" , "2026-11-19T05:00:00Z" }
	for _ , history := range histories {
		for _ , moment := range moments {
			for _ , days := range []int{ 0 , 30 } {
				input := object{ "history": history.entries , "now": moment , "cooloff_days": days , "time_zone": "America/New_York" }
				name := fmt.Sprintf( "%s, %s, %d days" , history.name , moment , days )
				cases = append( cases , testCase{ "cooloff" , name , input , visits.Evaluate( history.entries , utc( moment ) , days , newYork ) } )
				for _ , size := range []int{ 0 , 4 } {
					cases = append( cases , testCase{ "balance" , fmt.Sprintf( "%s, size %d" , name , size ) ,
						object{ "history": history.entries , "now": moment , "cooloff_days": days , "time_zone": "America/New_York" , "family_size": size , "allowance": allowance } ,
						visits.ComputeBalance( history.entries , size , allowance , utc( moment ) , days , newYork ) } )
				}
			}
		}
	}
	for _ , item := range []struct{ name string; request visits.ShoppingRequest }{
		{ "ordinary" , visits.ShoppingRequest{ ShoppingFor: 4 , ClothingPerPerson: 6 , PantsLimit: 3 , ShoesLimit: 1 , AccessoriesLimit: 2 , SeasonalLimit: 1 , Boys: 1 , Girls: 1 , Men: 1 , Women: 1 , FamilyName: "Sample Family" , Language: "es" } } ,
		{ "default clothing" , visits.ShoppingRequest{ ShoppingFor: 2 } } ,
		{ "only guests" , visits.ShoppingRequest{ ShoppingFor: 0 , ClothingPerPerson: 6 , Guests: 2 , PrintGuestTickets: true } } ,
		{ "negative and huge" , visits.ShoppingRequest{ ShoppingFor: -3 , ClothingPerPerson: 5000 , PantsLimit: -1 , Guests: 1001 , Boys: -2 } } ,
	} {
		cleaned := item.request.Clean( 6 )
		at := utc( "2026-06-27T03:30:00Z" )
		cases = append( cases , testCase{ "shopping_visit" , item.name ,
			object{ "request": item.request , "default_clothing": 6 , "client_id": "family-1" , "name": "Sample Family" , "barcode": "9000000001" , "at": at , "time_zone": "America/New_York" , "station": "front-desk" } ,
			object{ "cleaned": cleaned , "visit": visits.NewShoppingVisit( "family-1" , "Sample Family" , cleaned , "9000000001" , at , newYork , "front-desk" ) } } )
	}
	entries := []visits.Entry{ last , older , denied , tied }
	tallies := map[string]visits.Tally{ "2026-05-28": { ShoppedFor: 7 } , "2026-04-01": { ShoppedFor: 3 , Note: "paper" } , "2026-04-02": { Note: "nobody" } }
	cases = append( cases , testCase{ "day_totals" , "paper-only days included" , object{ "entries": entries , "tallies": tallies } , visits.Summarize( entries , tallies ) } )
	return
}

// ---------------------------------------------------------------------------
// settings
// ---------------------------------------------------------------------------

func settingCases() ( cases []testCase ) {
	for _ , item := range []struct{ path string; values []any }{
		{ "max_family_size" , []any{ "10" , " 10 " , 10.0 , "10.0" , "10.5" , "51" , "-1" , "" , "ten" , nil , true } } ,
		{ "check_in_cooloff_days" , []any{ "0" , "365" , "366" } } ,
		{ "similarity_threshold" , []any{ "0" , "10" , "11" } } ,
		{ "auto_verify_zipcode" , []any{ "12345" , "" , "1234" , "12345-6789" , 12345.0 } } ,
		{ "time_zone" , []any{ "America/New_York" , "UTC" , "Nowhere/City" , "" } } ,
		{ "ical_url" , []any{ "https://example.com/calendar.ics" , "" , "example.com" , "https://example.com/a b" } } ,
		{ "ticket.handoff_qr" , []any{ true , "true" , "1" , "f" , "yes" , 1.0 } } ,
		{ "printer.page_width" , []any{ "4" , "4.25" , "0.5" , "21" , "wide" } } ,
		{ "not.a.setting" , []any{ "1" } } ,
	} {
		for _ , value := range item.values {
			result , ok := settings.Normalize( item.path , value )
			if ok == false { result = nil }
			cases = append( cases , testCase{ "setting" , fmt.Sprintf( "%s = %v (%T)" , item.path , value , value ) , object{ "path": item.path , "value": value } , object{ "value": result , "ok": ok } } )
		}
	}
	return
}

// ---------------------------------------------------------------------------
// the whole closet: search, lists, duplicates, merging, exports
// ---------------------------------------------------------------------------

type world struct {
	store    *docs.Store
	service  *closet.Service
	close    func()
}

type family struct {
	ID     string         `json:"id"`
	Record clients.Client `json:"record"`
}

type closetData struct {
	Now      time.Time               `json:"now"`
	Settings object                  `json:"settings"`
	Clients  []family                `json:"clients"`
	Visits   []visits.Entry          `json:"visits"`
	Tallies  map[string]visits.Tally `json:"tallies"`
}

func open( data closetData ) ( result world ) {
	dir , err := os.MkdirTemp( "" , "testcases-" )
	check( err )
	cfg := &config.Config{ ProjectName: "test" , AppDir: dir , DatabasePath: filepath.Join( dir , "app.db" ) , StorageDir: dir , SecretKey: testKey , DatabaseNoSync: true }
	store , err := db.Open( cfg , append( append( []string{} , docs.Buckets... ) , settings.Buckets... )... )
	check( err )
	docs_store , err := docs.Open( store , func() time.Time { return clockAt } )
	check( err )
	settings_service , err := settings.New( docs_store , store , cfg )
	check( err )
	_ , err = settings_service.Update( data.Settings )
	check( err )
	idx := index.New()
	check( idx.Attach( docs_store ) )
	for _ , item := range data.Clients {
		_ , err = docs_store.Put( clients.Collection , item.ID , item.Record )
		check( err )
	}
	for _ , item := range data.Visits {
		_ , err = docs_store.Put( visits.Collection , item.ID , item.Visit )
		check( err )
	}
	for _ , day := range sortedDays( data.Tallies ) {
		_ , err = docs_store.Put( visits.TallyCollection , day , data.Tallies[ day ] )
		check( err )
	}
	result = world{ docs_store , closet.New( docs_store , idx , settings_service , "front-desk" ) , func() {
		store.Close()
		os.RemoveAll( dir )
	} }
	return
}

func sortedDays( tallies map[string]visits.Tally ) ( days []string ) {
	for day := range tallies { days = append( days , day ) }
	sort.Strings( days )
	return
}

func invented() ( data closetData ) {
	random := rand.New( rand.NewSource( 20261219 ) )
	firsts := []string{ "Ana" , "Bo" , "Carla" , "Dmitri" , "Elif" , "Farah" , "Grace" , "Hugo" , "Inés" , "Jamal" , "Kwame" , "Léa" , "Mateo" , "Nia" , "Omar" , "Priya" }
	lasts := []string{ "López" , "Kim" , "Pearson" , "Okafor" , "Yılmaz" , "Nguyen" , "Smith" , "Pierce" , "García" , "Haddad" }
	months := []string{ "January" , "March" , "May" , "August" , "October" }
	data = closetData{ Now: clockAt , Settings: object{ "auto_verify_zipcode": localZip , "time_zone": "America/New_York" , "max_family_size": "10" } , Tallies: map[string]visits.Tally{
		"2026-06-27": { ShoppedFor: 5 , Note: "printer was down" } , "2026-05-30": { ShoppedFor: 12 } , "2026-04-25": { Note: "closed early" } } }
	add := func( first string , middle string , last string , change func( record *clients.Client ) ) {
		number := len( data.Clients ) + 1
		record := clients.Client{
			Barcodes: []string{ fmt.Sprintf( "9%09d" , number ) } , PhoneNumber: fmt.Sprintf( "555-01%02d" , number ) , EmailAddress: fmt.Sprintf( "family%d@example.com" , number ) ,
			Language: "en" , CreatedAt: clockAt.AddDate( 0 , 0 , -200+number ) , AuthorizedAliases: []clients.Person{} , FamilyMembers: members( random.Intn( 5 ) ) ,
			Identity: clients.Person{ FirstName: first , MiddleName: middle , LastName: last , DateOfBirth: clients.DateOfBirth{ Month: months[ number%len( months ) ] , Day: 1 + number%28 , Year: 1950 + number } ,
				Address: clients.Address{ StreetNumber: fmt.Sprint( 100 + number ) , StreetName: fmt.Sprintf( "Sample Street %d" , number ) , City: "Sampleton" , State: "OH" , ZipCode: "99999" } } ,
		}
		if change != nil { change( &record ) }
		clients.Normalize( &record )
		data.Clients = append( data.Clients , family{ fmt.Sprintf( "family-%02d" , number ) , record } )
	}
	used := map[string]bool{}
	for len( data.Clients ) < 40 {
		first , last := firsts[ random.Intn( len( firsts ) ) ] , lasts[ random.Intn( len( lasts ) ) ]
		if used[ first+last ] { continue }
		used[ first+last ] = true
		add( first , "" , last , nil )
	}
	// Likely duplicates, and people who must not be taken for one.
	birthday := clients.DateOfBirth{ Month: "July" , Day: 4 , Year: 1975 }
	add( "Rosa" , "" , "Delgado" , func( record *clients.Client ) { record.Identity.DateOfBirth = birthday; record.PhoneNumber = "555-0190" } )
	add( "rosa" , "maria" , "DELGADO" , func( record *clients.Client ) { record.PhoneNumber = "555-0190"; record.Barcodes = []string{ "4455" , "007" }; record.Verified = true; record.FamilyMembers = nil } )
	add( "Rosa" , "" , "Delgado-Ruiz" , func( record *clients.Client ) { record.Identity.DateOfBirth = birthday; record.FamilyMembers = nil; record.AuthorizedAliases = []clients.Person{ person( "Tomás" , "Ruiz" , 40 ) } } )
	add( "Walter" , "" , "Quincy" , func( record *clients.Client ) { record.PhoneNumber = "555-0191"; record.Identity.DateOfBirth.Year = 1950 } )
	add( "Walter" , "" , "Quincy" , func( record *clients.Client ) { record.PhoneNumber = "555-0191"; record.Identity.DateOfBirth.Year = 1980; record.Identity.MiddleName = "Junior" } )
	add( "Theodora" , "" , "Vance" , func( record *clients.Client ) { record.Barcodes = []string{ "7001" } } )
	add( "Theodore" , "" , "Vance" , func( record *clients.Client ) { record.Barcodes = []string{ "7001" } } )
	add( "Beatrix" , "" , "Ito" , func( record *clients.Client ) { record.Barcodes = []string{ "7002" }; record.PhoneNumber = "555-0192" } )
	add( "Casimir" , "" , "Ito" , func( record *clients.Client ) { record.Barcodes = []string{ "7002" }; record.PhoneNumber = "555-0192" } )

	assigned := clockAt.AddDate( 0 , -3 , 0 )
	for position := range data.Clients {
		if position%3 == 0 {
			record := &data.Clients[ position ].Record
			record.BarcodeAssigned = map[string]time.Time{ record.Barcodes[ 0 ]: assigned.Add( time.Duration( position ) * time.Hour ) }
		}
	}
	for number := 1; number <= 120; number++ {
		at := clockAt.AddDate( 0 , 0 , -7*random.Intn( 12 ) ).Add( time.Duration( random.Intn( 240 ) ) * time.Minute ).Add( -5 * time.Hour )
		owner := data.Clients[ random.Intn( len( data.Clients ) ) ]
		kind := []string{ visits.KindNormal , visits.KindNormal , visits.KindNormal , visits.KindForced , visits.KindDenied }[ random.Intn( 5 ) ]
		entry := visitAt( fmt.Sprintf( "visit-%03d" , number ) , owner.ID , at , kind , 1+random.Intn( 5 ) , newYork )
		entry.Visit.Name = owner.Record.Name()
		entry.Visit.Guests = random.Intn( 3 )
		entry.Visit.Ticket.Barcode = owner.Record.Barcodes[ 0 ]
		entry.Visit.Ticket.FamilyName = owner.Record.Name()
		if kind == visits.KindDenied { entry.Visit.TimeRemainingMS = 86400000 }
		if number%10 == 0 { entry.Visit.LegacyType = "first" }
		data.Visits = append( data.Visits , entry )
	}
	return
}

func ids( list []index.Client ) ( result []string ) {
	result = []string{}
	for _ , client := range list { result = append( result , client.ID ) }
	return
}

func grid( content []byte ) ( sheets []object ) {
	file , err := excelize.OpenReader( bytes.NewReader( content ) )
	check( err )
	defer file.Close()
	for _ , name := range file.GetSheetList() {
		rows , err := file.GetRows( name )
		check( err )
		sheets = append( sheets , object{ "sheet": name , "rows": rows } )
	}
	return
}

func closetCases() ( cases []testCase ) {
	data := invented()
	before := open( data )
	defer before.close()
	service , idx := before.service , before.service.Index

	// Every case below starts from this one set of records.
	cases = append( cases , testCase{ "records" , "the records every case in this file uses" , nil , data } )

	for _ , query := range []string{ "" , "ana" , "lopez" , "LÓPEZ" , "pear" , "pearsen" , "pi" , "rosa del" , "ruiz" , "smith a" , "yilmaz" , "zzz" , "q" , "walter quincy" , "o" } {
		for _ , limit := range []int{ 0 , 3 } {
			cases = append( cases , testCase{ "search" , fmt.Sprintf( "%q, limit %d" , query , limit ) , object{ "query": query , "limit": limit } , ids( idx.Search( query , limit ) ) } )
		}
	}
	for _ , barcode := range []string{ "4455" , "7001" , "7002" , "007" , "7" , "" } {
		cases = append( cases , testCase{ "by_barcode" , barcode , barcode , ids( idx.ByBarcode( barcode ) ) } )
	}
	for _ , limit := range []int{ 0 , 10 } {
		recent := []views.Summary{}
		for _ , row := range idx.Recent( limit ) {
			last := row.Last
			recent = append( recent , views.NewSummary( row.Client , &last , row.Count , newYork ) )
		}
		cases = append( cases , testCase{ "recent" , fmt.Sprintf( "limit %d" , limit ) , limit , recent } )
	}
	cases = append( cases , testCase{ "days" , "every collection day" , nil , views.Days( idx.Days() ) } )
	var exported []export.Day
	for _ , summary := range idx.Days() {
		entries := idx.Day( summary.Day )
		exported = append( exported , export.Day{ Summary: summary , Entries: entries } )
		cases = append( cases , testCase{ "day" , summary.Day , summary.Day , views.CheckIns( entries , newYork ) } )
	}
	all := []string{}
	for _ , item := range data.Clients { all = append( all , item.ID ) }
	cases = append( cases , testCase{ "first_visits" , "every family" , all , idx.FirstVisits( all ) } )
	for _ , item := range data.Clients {
		standing , err := service.Standing( item.ID )
		check( err )
		view := views.User( standing.Client , &standing , newYork )
		// The revision stamp belongs to the old sync and has no equivalent.
		delete( view , "_rev" )
		delete( view , "modified_date" )
		delete( view , "modified_time" )
		cases = append( cases , testCase{ "family_view" , item.ID , item.ID , object{ "outcome": standing.Outcome , "user": view } } )
		similar , err := service.Similar( item.ID )
		check( err )
		alike := ids( similar )
		sort.Strings( alike )
		cases = append( cases , testCase{ "similar" , item.ID , item.ID , alike } )
	}
	// The old app leaves the order of same-named records open, so sort by id.
	groups := []object{}
	for _ , group := range service.Duplicates() {
		found := []object{}
		for _ , member := range group.Members {
			reasons := member.Reasons
			if reasons == nil { reasons = []string{} }
			found = append( found , object{ "id": member.Client.ID , "reasons": reasons } )
		}
		sort.Slice( found , func( i , j int ) bool { return found[ i ][ "id" ].( string ) < found[ j ][ "id" ].( string ) } )
		groups = append( groups , object{ "members": found } )
	}
	cases = append( cases , testCase{ "duplicates" , "every group" , nil , groups } )
	cases = append( cases , testCase{ "barcode_rows" , "every barcode" , nil , service.BarcodeRows() } )

	history , err := export.Workbook( exported , views.DayLabel , newYork , clockAt )
	check( err )
	cases = append( cases , testCase{ "export_history" , "cells by sheet" , nil , grid( history ) } )
	barcodes , err := export.Barcodes( service.BarcodeRows() , newYork , clockAt )
	check( err )
	cases = append( cases , testCase{ "export_barcodes" , "cells by sheet" , nil , grid( barcodes ) } )

	// Each merge starts again from the same records.
	for _ , merge := range []struct{ keep string; others []string }{
		{ "family-41" , []string{ "family-42" } } , { "family-42" , []string{ "family-41" , "family-43" } } , { "family-46" , []string{ "family-47" } } ,
	} {
		after := open( data )
		merged , err := after.service.MergeClients( merge.keep , merge.others , hlc.Stamp{} )
		check( err )
		moved := []string{}
		for _ , entry := range after.service.Index.VisitsOf( merge.keep ) { moved = append( moved , entry.ID ) }
		cases = append( cases , testCase{ "merge" , fmt.Sprintf( "%s keeps %v" , merge.keep , merge.others ) , object{ "keep": merge.keep , "others": merge.others } ,
			object{ "record": merged.Record , "visits": moved , "families_left": len( after.service.Index.Clients() ) } } )
		after.close()
	}
	return
}
