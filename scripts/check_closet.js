#!/usr/bin/env node
// Runs the closet's browser scripts against a running app, as several laptops
// would, and checks what the closet does with them (desk.js), replacing its key,
// and the PIN lockout. The app must be new, with no closet yet: this makes one,
// and saves invented families. The rules themselves are checked by
// check_rules.js.
//
//   node scripts/check_closet.js <app url> <website url> <login link of the owner> <login link of a user> [file]
//
// The app has website.enabled on, and the website (site/) is started with
// -closet and the app's website.sock.
//
// file, when given, gets the closet key in use at the end.
const fs = require( "fs" );
const { load } = require( "./closet_page.js" );

let failed = 0;
function check( name , ok , more ) {
  if ( ok ) return;
  failed += 1;
  console.error( "FAIL " + name + ( more === undefined ? "" : " " + JSON.stringify( more ) ) );
}
const refused = async ( promise ) => { try { await promise; return ""; } catch ( error ) { return error.code || error.message; } };

// VaultStore's, in memory.
class Kept {
  constructor() { this.rows = new Map(); }
  async update( name , change ) {
    const before = this.rows.has( name ) ? this.rows.get( name ) : null;
    const after = change( before );
    if ( after === null ) this.rows.delete( name );
    else if ( after !== undefined ) this.rows.set( name , after );
    return after === undefined ? before : after;
  }
  get( name ) { return this.update( name , () => undefined ); }
}

// What the screens call, on two laptops: ann a user's, bob an admin's.
async function desks( ann , bob ) {
  const meet = async () => { for ( const at of [ ann , bob , ann ] ) { await at.sync(); await at.desk.refresh(); } };
  await meet();
  const before = bob.desk.settings().values;
  await bob.desk.saveSettings( { time_zone: "America/New_York" , max_family_size: "4" , auto_verify_zipcode: "12345" , similarity_threshold: "3" , "balance.shoes": 2 , "station.name": "Front desk" } );
  check( "one bad setting saves none" , ( await refused( bob.desk.saveSettings( { "balance.shoes": 9 , max_family_size: "lots" } ) ) ) === "closet_setting_int" && bob.desk.settings().values[ "balance.shoes" ] === 2 );
  await meet();
  const values = ann.desk.settings().values;
  check( "settings reach everyone" , values.max_family_size === 4 && values[ "balance.shoes" ] === 2 && values.auto_verify_zipcode === "12345" , values );
  check( "a laptop's own stay there" , values[ "station.name" ] === "" && bob.desk.settings().values[ "station.name" ] === "Front desk" );

  // Registered, found and checked in, all without a network.
  ann.net.down = true;
  const form = { identity: { first_name: "  marisol " , last_name: "TESTÍNEZ" , address: { zipcode: "12345" } } , phone_number: "555-0177" , family_members: [ 1 , 2 , 3 , 4 , 5 ].map( ( age ) => ( { age: age } ) ) , language: "es" };
  const made = await ann.desk.register( form );
  check( "registered by the rules" , made.name_string === "Marisol Testínez" && made.verified && made.family_size === 4 && made.family_members.length === 3 && /^9\d{9}$/.test( made.barcodes[ 0 ] ) , made );
  check( "found" , [ ann.desk.search( "testinez mari" )[ 0 ] , ann.desk.byBarcode( " " + made.barcodes[ 0 ] + " " ) ].every( ( each ) => each && each.uuid === made.uuid ) && ann.desk.byBarcode( "none" ) === null );
  const screen = ann.desk.checkInScreen( made.uuid );
  check( "may come" , screen.result.first_ever && screen.user.balance.shoes.available === 8 && screen.ticket.shopping_for === 4 , screen );
  const [ came , twice ] = await Promise.allSettled( [ ann.desk.checkIn( made.uuid , screen.ticket ) , ann.desk.checkIn( made.uuid , screen.ticket ) ] );
  check( "a double click is one check-in" , came.status === "fulfilled" && twice.status === "rejected" && twice.reason.code === "closet_recent_visit" && twice.reason.visit_id === came.value.ULID , [ came , twice ] );
  check( "the visit" , came.value.shopping.tops === 24 && came.value.station === "Tester" && came.value.name === "Marisol Testínez" , came.value );
  const now = ann.desk.family( made.uuid );
  const code = made.barcodes[ 0 ];
  const read = ( text ) => ann.desk.index.ticketCode( text );
  check( "a ticket's code finds its check-in" , came.value.number === 1 && ann.desk.barcodeIn( code + "-1" ) === code && ann.desk.index.ticketVisits( read( code + "-1" ) ).map( ( visit ) => visit.id ).join() === came.value.ULID && !ann.desk.index.ticketVisits( read( code + "-2" ) ).length );
  check( "a plain code stays whole" , read( code ).number === 0 && read( "nobody-12" ).barcode === "nobody-12" && ann.desk.index.nextNumber( made.uuid ) === 2 );
  check( "waiting and used up" , !now.allowed_to_checkin && now.balance.shoes.available === 0 && now.check_in_count === 1 , now.balance );
  check( "still offline" , ( await ann.store.sync.status() ).state === "offline" );
  const named = async ( choice ) => {
    const { uuid } = await ann.desk.register( { identity: { first_name: "Ana" , last_name: "Prueba" } , ...( choice === undefined ? {} : { ticket_name: choice } ) } );
    const name = ann.desk.ticketName( ann.desk.found( uuid ) );
    await ann.store.remove( "clients" , uuid );
    return name;
  };
  check( "a family's own choice of name" , [ await named() , await named( "" ) , await named( "last" ) , await named( "none" ) ].join( "|" ) === "Ana Prueba|Ana Prueba|Prueba|" );
  check( "a merge needs the server" , ( await refused( ann.desk.merge( made.uuid , [ ( await ann.desk.register( {} ) ).uuid ] ) ) ) === "closet_needs_server" );
  const temp = ann.desk.index.search( "temp" )[ 0 ];
  check( "no name yet" , /^Temp \d{6} \d{6}$/.test( temp.name ) , temp.name );
  ann.net.down = false;
  await meet();
  check( "a second laptop sees the check-in" , ( await refused( bob.desk.checkIn( made.uuid , screen.ticket ) ) ) === "closet_recent_visit" );
  const here = bob.desk.hereToday().find( ( row ) => row.uuid === made.uuid );
  const day = bob.desk.day( here ? here.last_check_in_date : "01JAN2000" );
  check( "today" , here && day.check_ins.find( ( each ) => each.uuid === made.uuid ).first_visit === true , day );

  // Two forms open on one family at once, each changing something else.
  const form_ann = ann.desk.family( made.uuid ) , form_bob = bob.desk.family( made.uuid );
  await ann.desk.update( made.uuid , form_ann , { ...form_ann , phone_number: "555-0178" } );
  await meet();
  await bob.desk.update( made.uuid , form_bob , { ...form_bob , email_address: "marisol@example.com" , barcodes: form_bob.barcodes.concat( "0042" ) } );
  await meet();
  const both = ann.desk.family( made.uuid );
  check( "both forms are kept" , both.phone_number === "555-0178" && both.email_address === "marisol@example.com" && both.barcodes[ 1 ] === "0042" && both.created_date === made.created_date && Object.keys( both.barcode_assigned ).length === 2 , both );
  const stored = await ann.read( made.uuid );
  check( "nothing worked out is stored" , ![ "balance" , "check_ins" , "uuid" , "name_string" , "created_date" ].some( ( name ) => name in stored ) && stored.created_at !== "" , Object.keys( stored ) );

  // The same day's paper tickets, counted on two laptops.
  const label = here.last_check_in_date , manual = ann.desk.day( label ).manual;
  ann.net.down = bob.net.down = true;
  await ann.desk.setTally( label , { shopped_for: 7 } );
  await bob.desk.setTally( label , { note: " printer down " } );
  ann.net.down = bob.net.down = false;
  await meet();
  await meet();
  for ( const at of [ ann , bob ] ) check( "both tallies" , at.desk.day( label ).manual.shopped_for === 7 && at.desk.day( label ).manual.note === "printer down" , at.desk.day( label ).manual );

  // One person registered twice, and merged while a laptop that does not know
  // yet checks the other one in.
  const again = await ann.desk.register( { ...form , barcodes: [ "0077" ] , email_address: "second@example.com" } );
  await meet();
  const group = bob.desk.duplicates().find( ( each ) => each.members.some( ( member ) => member.uuid === again.uuid ) );
  check( "a likely duplicate" , group && group.members.length === 2 && group.members[ 0 ].reasons.includes( "name" ) , group );
  check( "a user may not merge" , ( await refused( ann.desk.merge( made.uuid , [ again.uuid ] ) ) ) === "admin_only" && ann.desk.index.families.has( again.uuid ) && ann.desk.family( made.uuid ).barcodes.length === 2 );
  ann.net.down = true;
  const late = await ann.desk.checkIn( again.uuid , { shopping_for: 1 , shoes_limit: 1 } );
  const merged = await bob.desk.merge( made.uuid , [ again.uuid ] );
  check( "merged" , merged.barcodes.join() === [ ...both.barcodes , "0077" ].join() && merged.email_address === "marisol@example.com" && !bob.desk.index.families.has( again.uuid ) , merged );
  ann.net.down = false;
  await meet();
  for ( const at of [ ann , bob ] ) {
    const family = at.desk.family( again.uuid );
    check( "the late check-in is found" , family.uuid === made.uuid && family.check_ins.some( ( each ) => each.ULID === late.ULID && each.uuid === made.uuid ) && family.check_in_count === 2 , family.check_ins );
  }
  check( "gone is gone" , ( await refused( bob.desk.merge( made.uuid , [ "nobody" ] ) ) ) === "closet_gone" );

  // A spreadsheet is a zip with something in it.
  for ( const file of [ bob.desk.exportHistory() , bob.desk.exportDay( label ) , bob.desk.exportBarcodes() ] ) {
    check( "spreadsheet " + file.name , file.bytes[ 0 ] === 0x50 && file.bytes[ 1 ] === 0x4B && file.bytes.length > 2000 , file.bytes.length );
  }

  // Tidy up, and put the settings and the tally back.
  for ( const visit of bob.desk.index.visitsOf( made.uuid ).slice() ) await bob.desk.removeVisit( visit.id );
  for ( const each of [ made.uuid , temp.id ] ) await bob.desk.remove( each );
  await bob.desk.setTally( label , manual );
  await bob.desk.saveSettings( before );
  await meet();
  check( "the desks are tidy" , !ann.desk.index.families.has( made.uuid ) && ann.desk.index.visitsOf( made.uuid ).length === 0 && ann.desk.settings().values.max_family_size === before.max_family_size );
}

// The codes of families' phones, on two laptops: ann a user's, bob an admin's.
async function phones( ann , bob ) {
  const { PhoneCode , ClosetPass } = ann.page;
  const meet = async () => { for ( const at of [ bob , ann , bob ] ) { await at.sync(); await at.desk.refresh(); } };
  const seal = ( details ) => PhoneCode.seal( details , bob.desk.websiteKey.public );
  await meet();
  const before = bob.desk.settings().values;
  const signed = { sheet: PhoneCode.sheet( { identity: { first_name: "Phona" , last_name: "Sample" , address: { city: "Dayton" } } , phone_number: "937-555-0142" , language: "es" , family_size: 2 , family_members: [ { age: 9 , sex: "female" } ] } ) , edit: "000000000001" , sign_up: "0000000000aa" };
  check( "no website key yet" , ann.desk.websiteKey === null && ( await refused( ann.desk.readCode( "MC2-ABCD" ) ) ) === "closet_no_website_key" );
  const pair = await PhoneCode.makeKey() , stranger = await PhoneCode.makeKey();
  check( "a website key that is not a pair is refused" , ( await refused( bob.desk.setWebsiteKey( stranger.private , pair.public ) ) ) === "closet_website_key_wrong" && bob.desk.websiteKey === null );
  await bob.desk.setWebsiteKey( pair.private , pair.public );
  await bob.desk.saveSettings( { "ticket.public_url": "https://example.org" , "ticket.code_holds": "info" , max_family_size: "4" } );
  await meet();
  check( "the key reaches everyone" , ann.desk.websiteKey && ann.desk.websiteKey.private === bob.desk.websiteKey.private );

  // A sign-up, read offline.
  ann.net.down = true;
  const code = await ann.desk.readCode( await seal( signed ) );
  check( "nobody signed up with it yet" , ann.desk.signedUp( code ) === null );
  const made = await ann.desk.register( { ...PhoneCode.record( code.sheet ) , sign_up: code.sign_up , phone_edits: [ code.edit ] } );
  check( "a sign-up" , made.name_string === "Phona Sample" && made.language === "es" && made.family_members[ 0 ].sex === "female" , made );
  const again = await ann.desk.readCode( await seal( signed ) );
  check( "the same code finds them" , ann.desk.signedUp( again ).id === made.uuid && !Object.keys( ann.desk.phoneChanges( made.uuid , again ) ).length );

  // Changes, from what the laptop gave the phone.
  const [ barcode ] = made.barcodes;
  const told = async ( desk ) => PhoneCode.openTicket( await desk.ticketInfo( made.uuid , barcode ) , barcode , desk.websiteKey );
  const phone = async ( desk ) => PhoneCode.readTicket( await desk.ticketInfo( made.uuid , barcode ) , barcode , desk.websiteKey.public );
  const less = await phone( ann.desk );
  check( "a ticket fills in the least by itself" , less.told.sheet[ "identity.first_name" ] === "Phona" && less.told.sheet.family_size === 2 && less.told.on_file.sort().join() === "identity.address.city,phone_number" && !( "phone_number" in less.told.sheet ) && !( "ticket_name" in less.told.sheet ) && less.rest === "" , less );
  ann.net.down = false;
  await bob.desk.saveSettings( { "ticket.fill_form": "off" } );
  await meet();
  const locked = await told( ann.desk );
  check( "or only the closet reads it" , ( await phone( ann.desk ) ).told === null && locked[ "identity.first_name" ] === "Phona" && !( "phone_number" in locked ) , locked );
  await bob.desk.saveSettings( { "ticket.phone_info": "all" } );
  check( "all, and only the closet reads it" , ( await phone( bob.desk ) ).told === null && ( await told( bob.desk ) ).phone_number === "937-555-0142" );
  await bob.desk.saveSettings( { "ticket.fill_form": "on" , "ticket.name": "last" } );
  const last = await phone( bob.desk );
  check( "the whole name, with only the last printed" , last.told.sheet[ "identity.last_name" ] === "Sample" && last.told.sheet[ "identity.first_name" ] === "Phona" , last );
  await bob.desk.saveSettings( { "ticket.name": "none" } );
  const nameless = await phone( bob.desk );
  check( "no name printed, and still filled in" , nameless.told && nameless.told.sheet[ "identity.first_name" ] === "Phona" && nameless.told.sheet.family_size === 2 && !( "phone_number" in nameless.told.sheet ) , nameless );
  await bob.desk.saveSettings( { "ticket.name": "full" } );
  await bob.desk.saveSettings( { "ticket.phone_info": "all" } );
  await meet();
  ann.net.down = true;
  const info = await ann.desk.ticketInfo( made.uuid , barcode );
  const all = await told( ann.desk );
  check( "a ticket can have all their details" , all.phone_number === "937-555-0142" && all.family_members.length === 1 , all );
  const part = await phone( ann.desk );
  check( "and the phone still reads only the least" , part.told.sheet.family_size === 2 && !JSON.stringify( part.told ).includes( "0142" ) && !JSON.stringify( part.told ).includes( "Dayton" ) , part );
  check( "which the website cannot open" , ( await refused( PhoneCode.openLink( info , barcode , ann.desk.websiteKey.public ) ) ) === "closet_bad_code" );
  const { sheet: known } = await PhoneCode.openLink( await ann.desk.phoneInfo( made.uuid , barcode ) , barcode , ann.desk.websiteKey.public );
  check( "a phone gets them from the laptop" , known.phone_number === "937-555-0142" && known.email_address === "" && known.family_members.length === 1 , known );
  check( "and still scans at the desk" , ann.desk.barcodeIn( ClosetPass.code( "https://example.org" , barcode , 1 , info ) ) === barcode );
  const change = { sheet: PhoneCode.changes( known , { ...known , phone_number: "" , "identity.address.city": "Xenia" , "identity.first_name": "PHONA" , family_members: [ { age: 10 , sex: "female" , spouse: false } , { age: 40 , sex: "male" , spouse: true } ] , family_size: 3 } ) , barcode: barcode , edit: "000000000002" };
  const edited = await ann.desk.readCode( await seal( change ) );
  check( "what would change" , Object.keys( ann.desk.phoneChanges( made.uuid , edited ) ).sort().join() === "family_members,family_size,identity.address.city,phone_number" , ann.desk.phoneChanges( made.uuid , edited ) );
  check( "nothing changed yet" , ann.desk.family( made.uuid ).phone_number === "937-555-0142" );
  const done = await ann.desk.answerPhone( made.uuid , edited , Object.keys( ann.desk.phoneChanges( made.uuid , edited ) ) );
  const now = ann.desk.family( made.uuid );
  check( "accepted" , now.phone_number === "" && now.identity.address.city === "Xenia" && now.identity.first_name === "Phona" && now.family_size === 3 && now.family_members[ 1 ].spouse && now.barcodes[ 0 ] === barcode , now );
  check( "asked once" , !Object.keys( ann.desk.phoneChanges( made.uuid , edited ) ).length );
  await ann.desk.update( made.uuid , done.after , done.before );
  check( "undone, and asked again" , ann.desk.family( made.uuid ).phone_number === "937-555-0142" && Object.keys( ann.desk.phoneChanges( made.uuid , edited ) ).length === 4 );
  await ann.desk.answerPhone( made.uuid , edited , [ "identity.address.city" ] );
  check( "all but what was unticked" , ann.desk.family( made.uuid ).identity.address.city === "Xenia" && ann.desk.family( made.uuid ).family_size === 2 && ann.desk.family( made.uuid ).phone_number === "937-555-0142" && !Object.keys( ann.desk.phoneChanges( made.uuid , edited ) ).length );
  check( "a ticket says it was answered" , PhoneCode.splitTicket( await ann.desk.ticketInfo( made.uuid , barcode ) ).edit === edited.edit );
  ann.net.down = false;
  await meet();
  check( "the other laptop does not ask either" , !Object.keys( bob.desk.phoneChanges( made.uuid , edited ) ).length && bob.desk.signedUp( code ).id === made.uuid );

  // What anyone could put in a code.
  const odd = await ann.desk.readCode( await seal( { sheet: { language: "xx" , ticket_name: "evil" , "identity.first_name": "A\nB" , family_size: 900 } , barcode: barcode , edit: "000000000003" } ) );
  check( "an odd code" , !( "language" in odd.sheet ) && !( "ticket_name" in odd.sheet ) && odd.sheet[ "identity.first_name" ] === "A B" , odd );
  const large = await bob.desk.answerPhone( made.uuid , odd , [ "family_size" ] );
  check( "the family size has its limit" , large.after.family_size === 4 , large.after.family_size );

  // The name on their tickets: staff's to choose, or theirs too.
  const naming = await seal( { sheet: { ticket_name: "last" } , barcode: barcode , edit: "000000000004" } );
  check( "a family cannot choose it" , !( "ticket_name" in ( await bob.desk.readCode( naming ) ).sheet ) );
  const plain = bob.desk.family( made.uuid );
  await bob.desk.update( made.uuid , plain , { ...plain , ticket_name: "last" } );
  check( "staff can" , bob.desk.checkInScreen( made.uuid ).ticket.family_name === "Sample" );
  await bob.desk.saveSettings( { "ticket.name_by_family": "on" } );
  check( "a family can when an admin says so" , ( await bob.desk.readCode( naming ) ).sheet.ticket_name === "last" && ( await phone( bob.desk ) ).told.sheet.ticket_name === "last" );
  await bob.desk.saveSettings( { "ticket.name_by_family": "off" } );

  // A family with no name on its tickets, and no details on paper at all.
  const shown = bob.desk.family( made.uuid );
  await bob.desk.update( made.uuid , shown , { ...shown , ticket_name: "none" } );
  const unnamed = await phone( bob.desk );
  check( "a family without a name on theirs too" , bob.desk.checkInScreen( made.uuid ).ticket.family_name === "" && unnamed.told && unnamed.told.sheet[ "identity.first_name" ] === "Phona" , unnamed );
  await bob.desk.update( made.uuid , bob.desk.family( made.uuid ) , { ...bob.desk.family( made.uuid ) , ticket_name: "" } );
  await bob.desk.saveSettings( { "ticket.code_holds": "number" } );
  check( "switched off" , ( await bob.desk.ticketInfo( made.uuid , barcode ) ) === "" );
  await bob.desk.remove( made.uuid );
  await bob.desk.saveSettings( before );
  await meet();
}

// Tickets whose QR code is a link, on two laptops and a phone that asks the
// website. ann is a user's laptop, bob an admin's.
async function links( ann , bob , site ) {
  const { PhoneCode , ClosetPass } = ann.page;
  const share = async ( ...laptops ) => { for ( const at of laptops ) await at.desk.shareLinks(); };
  for ( const at of [ ann , bob ] ) { await at.sync(); await at.desk.refresh(); }
  const before = bob.desk.settings().values;
  await bob.desk.saveSettings( { "ticket.public_url": "https://example.org" } );
  await share( bob , ann );
  check( "a link is what tickets have" , ann.desk.linking() );

  // The phone: what it scanned, and the two calls it can make.
  const phone = async ( desk , id ) => {
    const text = ClosetPass.code( "https://example.org" , desk.family( id ).barcodes[ 0 ] , 12 , await desk.ticketInfo( id , desk.family( id ).barcodes[ 0 ] ) );
    const { secret } = ClosetPass.secret( text );
    const keys = await PhoneCode.linkKeys( secret );
    const ask = async ( body ) => {
      const response = await fetch( site + "/link/" + keys.id , body ? { method: "POST" , headers: { "Content-Type": "application/json" , Origin: site } , body: JSON.stringify( body ) } : {} );
      return { status: response.status , reply: await response.json() };
    };
    return {
      text: text , secret: secret , keys: keys , ask: ask,
      card: async () => { const { status , reply } = await ask(); return status === 200 ? PhoneCode.openCard( keys , reply.card ) : null; },
      save: async ( edit , sheet , closed = {} ) => ask( { edit: await PhoneCode.sealEdit( keys , { sheet: sheet , edit: edit , closed: Object.keys( closed ).length ? [ await PhoneCode.closeFields( keys , closed , desk.websiteKey.public ) ] : [] } ) } ),
      waits: async () => ( await ask() ).reply.edit !== "",
    };
  };
  const register = ( first_name ) => ann.desk.register( { identity: { first_name: first_name , last_name: "Linkson" , address: { city: "Dayton" } } , phone_number: "937-555-0143" , language: "es" , family_size: 2 , family_members: [ { age: 9 , sex: "female" } ] } );
  const made = await register( "Lina" );
  const lina = await phone( ann.desk , made.uuid );
  check( "nothing there before it is sent" , ( await lina.ask() ).status === 404 && ( await lina.save( "00000000000a" , { language: "en" } ) ).status === 404 );
  await share( ann );
  const card = await lina.card();
  check( "the least, and what is on file" , card && card.sheet[ "identity.first_name" ] === "Lina" && card.sheet.family_members.length === 1 && card.on_file.sort().join() === "identity.address.city,phone_number" && card.barcode === made.barcodes[ 0 ] && !card.all && !JSON.stringify( card ).includes( "0143" ) , card );
  await share( bob );
  check( "every laptop makes the same link" , ( await phone( bob.desk , made.uuid ) ).secret === lina.secret );

  // Saved twice, and found by a scan without a network.
  await lina.save( "00000000000b" , { language: "en" } );
  await lina.save( "00000000000c" , { language: "en" , "identity.first_name": "Lena" , family_size: 900 } , { phone_number: "937-555-0144" } );
  const sealed = JSON.stringify( await PhoneCode.openEdit( lina.keys , ( await lina.ask() ).reply.edit ) );
  check( "another phone cannot read a new number" , !sealed.includes( "0144" ) && sealed.includes( "Lena" ) , sealed );
  await ann.desk.shareLinks( false );
  ann.net.down = true;
  const scanned = ClosetPass.secret( lina.text );
  check( "a scan finds them offline" , scanned.number === 12 && ann.desk.byLink( scanned.secret ).id === made.uuid && ann.desk.byLink( "A".repeat( 26 ) ) === null );
  let waiting = ann.desk.waitingEdit( made.uuid );
  check( "what they changed, both kinds" , waiting && Object.keys( ann.desk.phoneChanges( made.uuid , waiting ) ).sort().join() === "family_size,identity.first_name,language,phone_number" , waiting && ann.desk.phoneChanges( made.uuid , waiting ) );
  check( "the record is as it was" , ann.desk.family( made.uuid ).identity.first_name === "Lina" );
  await ann.desk.answerPhone( made.uuid , waiting , [ "language" , "phone_number" ] );
  check( "some accepted, some not" , ann.desk.family( made.uuid ).phone_number === "937-555-0144" && ann.desk.family( made.uuid ).identity.first_name === "Lina" && ann.desk.waitingEdit( made.uuid ) === null );

  // They save again before that laptop is back.
  await lina.save( "00000000000d" , { "identity.address.city": "Xenia" } );
  await share( bob );
  check( "a laptop that is behind leaves it there" , await lina.waits() );
  ann.net.down = false;
  await share( ann );
  check( "the newer one still waits" , await lina.waits() && Object.keys( ann.desk.phoneChanges( made.uuid , ann.desk.waitingEdit( made.uuid ) ) ).join() === "identity.address.city" , ann.desk.waitingEdit( made.uuid ) );
  const after = await lina.card();
  check( "their page follows" , after.sheet.language === "en" && after.edit === "00000000000c" , after );
  await ann.desk.answerPhone( made.uuid , ann.desk.waitingEdit( made.uuid ) , [] );
  await share( ann );
  check( "ignored, and gone" , !await lina.waits() && ann.desk.family( made.uuid ).identity.address.city === "Dayton" );
  await share( bob );
  check( "the other laptop does not ask either" , bob.desk.waitingEdit( made.uuid ) === null );

  // All, minimal again, and a card that did not change is not sent again.
  await bob.desk.saveSettings( { "ticket.link_info": "all" } );
  await share( bob );
  const full = await lina.card();
  check( "all of it" , full.all && full.sheet.phone_number === "937-555-0144" && full.sheet[ "identity.address.city" ] === "Dayton" && !full.on_file.length , full );
  await bob.desk.saveSettings( { "ticket.link_info": "hints" } );
  await share( bob );
  const hinting = await lina.card();
  check( "hints of the rest" , !hinting.all && hinting.hints.phone_number === "•••-•••-0144" && hinting.hints[ "identity.address.city" ] === "D•••" && hinting.hints[ "identity.first_name" ] === "L•••" && hinting.hints[ "identity.last_name" ] === "L•••" && Object.keys( hinting.hints ).length === 4 && !/Dayton|937|Lina|Linkson/.test( JSON.stringify( hinting ) ) , hinting );
  await bob.desk.saveSettings( { "ticket.link_info": "minimal" } );
  await share( bob );
  const less = ( await lina.ask() ).reply.card;
  await share( ann , bob );
  check( "and the least again, once" , !( "phone_number" in ( await lina.card() ).sheet ) && !Object.keys( ( await lina.card() ).hints ).length && ( await lina.ask() ).reply.card === less );

  // Merged: both tickets open one family. A new QR code ends both.
  const twin = await register( "Lino" );
  await share( ann , bob );
  const lino = await phone( ann.desk , twin.uuid );
  await lino.save( "00000000000e" , { language: "ru" } );
  await bob.desk.merge( made.uuid , [ twin.uuid ] );
  await share( bob , ann );
  check( "a merged family's old ticket" , ( await lino.card() ).sheet[ "identity.first_name" ] === "Lina" && ann.desk.byLink( lino.secret ).id === made.uuid && ( await phone( ann.desk , made.uuid ) ).secret === lina.secret );
  waiting = ann.desk.waitingEdit( made.uuid );
  check( "with what they sent before" , waiting && ann.desk.phoneChanges( made.uuid , waiting ).language , waiting );
  await ann.desk.newLink( made.uuid );
  await share( ann , bob );
  const fresh = await phone( bob.desk , made.uuid );
  check( "a new QR code" , fresh.secret !== lina.secret && await fresh.card() && ( await lina.ask() ).status === 404 && ( await lino.ask() ).status === 404 && ann.desk.byLink( lina.secret ) === null && ann.desk.waitingEdit( made.uuid ) === null );

  // How the QR codes look, which only an admin's laptop sends.
  const look = async () => JSON.parse( ( await ( await fetch( site + "/look" ) ).json() ).look || "{}" );
  await bob.desk.saveSettings( { "qr.center": "none" , "qr.color": "#1d4ed8" } );
  await ann.sync();
  await ann.desk.refresh();
  await share( ann );
  check( "a user's laptop does not send the look" , ( await look() ).color !== "#1d4ed8" );
  await bob.desk.shareLinks( true , true );
  const shown = await look();
  check( "the look on the website" , shown.color === "#1d4ed8" && shown.center === "none" && shown.dots === "classy-rounded" , shown );

  // The other kinds end links, and a removed family has none.
  await bob.desk.saveSettings( { "ticket.code_holds": "number" } );
  await share( bob );
  check( "only the number" , ( await fresh.ask() ).status === 404 && ( await bob.desk.ticketInfo( made.uuid , made.barcodes[ 0 ] ) ) === "" );
  await bob.desk.saveSettings( { "ticket.code_holds": "link" } );
  await share( bob );
  check( "links again" , await fresh.card() !== null );
  await bob.desk.remove( made.uuid );
  await share( bob );
  check( "a removed family's link" , ( await fresh.ask() ).status === 404 );
  await bob.desk.saveSettings( before );
  await share( bob , ann );
}

// Files out and in again, on an admin's laptop. cut() makes a laptop that has
// another closet key.
async function files( bob , other_key ) {
  const { SheetReader , ClosetImport , ClosetExport , ClosetCopy , DocsCrypto , DocsSync } = bob.page;
  const { desk } = bob;
  const all = async () => {
    const held = {};
    for ( const name of [ "clients" , "visits" , "day_tallies" , "settings" ] ) held[ name ] = Object.fromEntries( ( await bob.store.list( name ) ).records.map( ( { id , data } ) => [ id , data ] ) );
    return held;
  };
  const kind = { families: ( sheets ) => ClosetImport.families( sheets , desk ) , visits: ( sheets ) => ClosetImport.checkIns( sheets , desk ) };
  const run = ( plan ) => ClosetImport.run( desk , ClosetImport.steps( plan , desk ) );
  // A file's rows changed by a person, saved, and read again.
  const edited = async ( file , change ) => {
    const sheets = ( await SheetReader.read( file.bytes , file.name ) ).map( ( { name , rows } ) => ( { name: name , rows: rows.map( ( row ) => row.cells ) } ) );
    change( sheets );
    return SheetReader.read( ClosetExport.workbook( sheets ) , file.name );
  };
  const set = ( sheet , id , header , value ) => { sheet.rows.find( ( row ) => row[ 0 ] === id )[ sheet.rows[ 0 ].indexOf( header ) ] = value; };
  const csv = ( ...lines ) => new TextEncoder().encode( lines.join( "\r\n" ) );
  await desk.refresh();

  // Left by an earlier check: a record this code does not know all of.
  check( "no copy without knowing all of it" , ( await refused( desk.exportCopy() ) ) === "closet_newer" );
  for ( const { id , readable } of ( await bob.store.list( "clients" ) ).records ) if ( !readable ) await bob.store.remove( "clients" , id );
  for ( const { id } of ( await bob.store.list( "settings" ) ).records ) if ( id.startsWith( "check-" ) ) await bob.store.remove( "settings" , id );

  const rosa = await desk.register( { identity: { first_name: "Rosa" , last_name: "Importada" , address: { street_number: "12" , street_name: "Elm & \"Oak\" <St>" , zipcode: "01234" } , date_of_birth: { month: "May" , day: 3 , year: 1980 } } , phone_number: "555-0199" , barcodes: [ "0042042" ] , family_members: [ { age: 4 , sex: "female" } , { age: 41 , sex: "male" , spouse: true , first_name: "Juan" } ] , authorized_aliases: [ { first_name: "Tia" , last_name: "Importada" } ] , language: "es" } );
  const twin = await desk.register( { identity: { first_name: "Quentin" , last_name: "Zweig" } , phone_number: "555-0188" } );
  const came = await desk.checkIn( rosa.uuid , { shopping_for: 3 , shoes_limit: 1 , guests: 1 , girls: 1 } );
  await desk.setTally( "2026-01-03" , { shopped_for: 9 , note: "storm" } );
  await bob.sync();
  await desk.refresh();
  const start = await all();

  // Out and in again changes nothing.
  const people = desk.exportFamilies() , history = desk.exportHistory();
  let plan = await kind.families( await SheetReader.read( people.bytes , people.name ) );
  check( "families as exported say nothing new" , plan.same === desk.index.families.size && ![ plan.added , plan.changed , plan.asks , plan.left , plan.unknown ].some( ( list ) => list.length ) , [ plan.same , plan.added.length , plan.changed.map( ( each ) => each.differences ) , plan.asks.length , plan.left , plan.unknown ] );
  plan = await kind.visits( await SheetReader.read( history.bytes , history.name ) );
  check( "nor do check-ins" , plan.same > 0 && ![ plan.added , plan.asks , plan.left , plan.tallies , plan.unknown ].some( ( list ) => list.length ) , plan );

  // Edited, with an empty cell, a new person and a new barcode.
  let sheets = await edited( people , ( [ families , members ] ) => {
    set( families , rosa.uuid , "Phone" , "555-0200" );
    set( families , rosa.uuid , "Last Name" , "" );
    set( families , rosa.uuid , "Zip" , 1234 );
    set( families , rosa.uuid , "Barcodes" , "777001" );
    members.rows.push( [ rosa.uuid , "" , "Member" , "" , "" , "" , "" , 7 , "boy" ] );
  } );
  plan = await kind.families( sheets );
  check( "one family changed" , plan.changed.length === 1 && plan.changed[ 0 ].differences.map( ( each ) => each.header ).join() === "Phone,Family Size,Barcodes,Member" && !plan.added.length && !plan.asks.length , plan.changed[ 0 ] );
  // Meanwhile someone changes something else of hers.
  await desk.update( rosa.uuid , desk.family( rosa.uuid ) , { ...desk.family( rosa.uuid ) , email_address: "rosa@example.com" } );
  const before_edit = await all();
  let saved = await run( plan );
  let now = desk.family( rosa.uuid );
  check( "the cells are saved, and nothing else" , saved.error === null && saved.done.length === 1 && now.phone_number === "555-0200" && now.identity.last_name === "Importada" && now.identity.address.zipcode === "01234" && now.barcodes.join() === "0042042,777001" && now.family_members.length === 3 && now.family_members[ 2 ].sex === "male" && now.family_members[ 1 ].first_name === "Juan" && now.email_address === "rosa@example.com" , now );
  plan = await kind.families( sheets );
  check( "the same file again" , !ClosetImport.steps( plan , desk ).length && !plan.left.length , plan );
  check( "undone" , ( await ClosetImport.undo( desk , saved.done ) ) === 0 && DocsSync.same( await all() , before_edit ) );
  saved = await run( await kind.families( sheets ) );
  await desk.update( rosa.uuid , desk.family( rosa.uuid ) , { ...desk.family( rosa.uuid ) , phone_number: "555-0333" } );
  await ClosetImport.undo( desk , saved.done );
  now = desk.family( rosa.uuid );
  check( "an undo leaves a later change" , now.phone_number === "555-0333" && now.barcodes.join() === "0042042" && now.family_members.length === 2 , now );
  await desk.update( rosa.uuid , now , rosa );

  // New ones, from a file someone made.
  const typed = csv( "First Name,Last Name,Phone,Barcodes,Family Size,Shoe" , "newton,IMPORTED,937-555-0100,,3," , "Quenton,Zweig,,,," , ",,,,," , "Bad,Number,,9.12E+09,,x" , "newton,IMPORTED,937-555-0100,,3," , "Wanda,Cardless,,0042042,," );
  sheets = await SheetReader.read( typed , "new.csv" );
  plan = await kind.families( sheets );
  check( "a typed file" , plan.added.map( ( each ) => each.name ).join() === "Newton Imported" && plan.asks.map( ( each ) => each.name ).sort().join() === "Quenton Zweig,Wanda Cardless" && plan.left.map( ( each ) => each.reason + each.where.number ).sort().join() === "import_cell5,import_twice6" && plan.unknown.join() === "Shoe" , plan );
  check( "the likely one is offered" , plan.asks.find( ( each ) => each.name === "Quenton Zweig" ).options[ 0 ].family.id === twin.uuid );
  plan.asks.find( ( each ) => each.name === "Wanda Cardless" ).choice = ClosetImport.ADD;
  const families_before = desk.index.families.size;
  saved = await run( plan );
  const added = saved.done.map( ( each ) => each.id );
  const newton = desk.family( plan.added[ 0 ].id );
  check( "added by the rules" , added.length === 2 && desk.index.families.size === families_before + 2 && newton.family_size === 3 && /^9\d{9}$/.test( newton.barcodes[ 0 ] ) && newton.created_date !== "" , newton );
  plan = await kind.families( sheets );
  check( "read again, they are here" , plan.same === 2 && !plan.added.length && plan.asks.length === 1 , plan );
  const bought = await desk.checkIn( newton.uuid , { shopping_for: 1 } );
  check( "one that came since stays" , ( await ClosetImport.undo( desk , saved.done ) ) === 1 && desk.index.families.has( newton.uuid ) && desk.index.families.size === families_before + 1 );
  await desk.removeVisit( bought.ULID );
  await desk.remove( newton.uuid );

  // Check-ins that were lost, with their families.
  const visits_before = ( await all() ).visits;
  const on_paper = await desk.day( "2026-01-03" );
  check( "on paper" , on_paper.manual.shopped_for === 9 );
  await desk.removeVisit( came.ULID );
  await desk.store.remove( "day_tallies" , "2026-01-03" );
  await desk.refresh();
  sheets = await SheetReader.read( history.bytes , history.name );
  plan = await kind.visits( sheets );
  check( "what is missing" , plan.added.length === 1 && plan.added[ 0 ].family === rosa.uuid && plan.tallies.length === 1 && !plan.asks.length , plan );
  saved = await run( plan );
  const again = ( await all() ).visits[ came.ULID ] , was = visits_before[ came.ULID ];
  check( "the check-in is back" , saved.done.length === 2 && again.client_id === rosa.uuid && again.day === was.day && again.at.slice( 0 , 19 ) === was.at.slice( 0 , 19 ) && again.shopping_for === 3 && again.guests === 1 && DocsSync.same( again.items , was.items ) && DocsSync.same( again.people , was.people ) && again.station === was.station , [ again , was ] );
  check( "the second time adds nothing" , !ClosetImport.steps( await kind.visits( sheets ) , desk ).length );
  check( "check-ins undone" , ( await ClosetImport.undo( desk , saved.done ) ) === 0 && !( came.ULID in ( await all() ).visits ) );
  await desk.putBackVisit( came.ULID , was );
  await desk.setTally( "2026-01-03" , { shopped_for: 9 , note: "storm" } );

  // By name only: one, none and an unclear one.
  const namesake = await desk.register( { identity: { first_name: "Quentin" , last_name: "Zweig" } , phone_number: "555-0111" } );
  sheets = await SheetReader.read( csv( "Date;Name;Time;Shopping For" , "3/14/2026;rosa importada;2:05 PM;2" , "2026-03-08;Quentin Zweig;10:00;1" , "2026-03-09;Quentin Zweig;10:00;1" , "2026-03-09;Nobody Atall;10:00;1" , "2026-02-30;Rosa Importada;10:00;1" , "2026-03-10;Rosa Importada;25:00;1" ) , "typed.csv" );
  plan = await kind.visits( sheets );
  check( "by name" , plan.added.length === 1 && plan.added[ 0 ].visit.at === "2026-03-14T18:05:00.000Z" && plan.asks.length === 2 && plan.asks[ 0 ].entries.length === 2 && plan.asks[ 0 ].options.length === 2 && plan.asks[ 1 ].options.length === 0 && plan.left.length === 2 , plan );
  check( "unclear ones are not guessed" , ClosetImport.steps( plan , desk ).length === 1 );
  plan.asks[ 0 ].choice = namesake.uuid;
  saved = await run( plan );
  check( "but put where someone says" , saved.done.length === 3 && desk.family( namesake.uuid ).check_in_count === 2 );
  plan = await kind.visits( sheets );
  plan.asks[ 0 ].choice = namesake.uuid;
  check( "and only once" , !ClosetImport.steps( plan , desk ).length );
  await ClosetImport.undo( desk , saved.done );
  await desk.remove( namesake.uuid );

  // The full copy.
  const whole = await all();
  const copy = await desk.exportCopy();
  check( "a copy of all" , copy.broken === 0 && copy.counts.clients === Object.keys( whole.clients ).length && !new TextDecoder().decode( copy.bytes ).includes( "Importada" ) );
  const box = ClosetCopy.read( copy.bytes ) , own = bob.store.client.scope;
  const open = async () => ClosetImport.copy( await ClosetCopy.open( box , own ) , desk );
  plan = await open();
  check( "nothing to put back" , !ClosetImport.steps( plan , desk ).length && !plan.asks.length && !plan.left.length , plan );
  check( "another key does not open it" , !ClosetCopy.fits( box , DocsCrypto.parseToken( other_key ) ) && ( await refused( ClosetCopy.open( box , DocsCrypto.parseToken( other_key ) ) ) ) === "copy_key" );
  const read = ( bytes ) => refused( ( async () => ClosetCopy.read( bytes ) )() );
  check( "a cut copy" , ( await read( copy.bytes.slice( 0 , -500 ) ) ) === "copy_damaged" && ( await read( people.bytes ) ) === "copy_unknown" && ( await read( csv( "{}" ) ) ) === "copy_unknown" );
  const middle = Math.floor( box.body.length / 2 );
  const bent = { ...box , body: box.body.slice( 0 , middle ) + ( box.body[ middle ] === "A" ? "B" : "A" ) + box.body.slice( middle + 1 ) };
  check( "a changed copy" , ( await refused( ClosetCopy.open( bent , own ) ) ) === "copy_damaged" );
  for ( const name of [ "visits" , "clients" , "day_tallies" , "settings" ] ) for ( const id of Object.keys( whole[ name ] ) ) if ( name !== "clients" || id !== twin.uuid ) await desk.store.remove( name , id );
  await desk.refresh();
  const held = desk.family( twin.uuid );
  await desk.update( twin.uuid , held , { ...held , phone_number: "555-0999" } );
  plan = await open();
  check( "all but one is missing" , plan.asks.length === 1 && plan.asks[ 0 ].id === twin.uuid , plan.asks );
  // What this code cannot read is left out, and said.
  const strange = plan.left.length;
  saved = await run( plan );
  const back = await all();
  check( "it stays as it is here" , back.clients[ twin.uuid ].phone_number === "555-0999" );
  delete back.clients[ twin.uuid ];
  const rest = structuredClone( whole );
  delete rest.clients[ twin.uuid ];
  check( "the rest is back as it was" , DocsSync.same( back , rest ) && strange === 0 , [ strange , plan.left ] );
  plan = await open();
  plan.asks[ 0 ].choice = ClosetImport.ADD;
  saved = await run( plan );
  check( "unless the copy's is picked" , saved.done.length === 1 && DocsSync.same( await all() , whole ) );
  await ClosetImport.undo( desk , saved.done );
  check( "and that can be undone" , desk.family( twin.uuid ).phone_number === "555-0999" );
  await run( plan );

  // A family merged into another after the copy stays merged.
  await bob.sync();
  await desk.refresh();
  await desk.merge( rosa.uuid , [ twin.uuid ] );
  plan = await open();
  check( "merged stays merged" , plan.merged === 1 && !plan.missing.clients.length , plan );
  plan = await kind.families( await SheetReader.read( people.bytes , people.name ) );
  check( "in a spreadsheet too" , plan.left.some( ( each ) => each.reason === "import_merged" ) && !plan.added.length , plan.left );

  // Files that are no such thing.
  check( "not a spreadsheet" , ( await refused( SheetReader.read( csv( "" ) , "a.csv" ) ) ) === "sheet_unknown" && ( await refused( SheetReader.read( new Uint8Array( [ 0xD0 , 0xCF , 0x11 , 0xE0 , 1 , 2 ] ) , "a.xls" ) ) ) === "sheet_old" );
  check( "a cut spreadsheet" , ( await refused( SheetReader.read( people.bytes.slice( 0 , -300 ) , "a.xlsx" ) ) ) === "sheet_damaged" );
  const flipped = people.bytes.slice();
  flipped[ 4000 ] ^= 1;
  check( "a changed spreadsheet" , ( await refused( SheetReader.read( flipped , "a.xlsx" ) ) ) === "sheet_damaged" );
  check( "the wrong one" , ( await refused( kind.families( await SheetReader.read( history.bytes , "h.xlsx" ) ) ) ) === "import_no_families" && ( await refused( kind.visits( await SheetReader.read( people.bytes , "p.xlsx" ) ) ) ) === "import_no_check_ins" );

  await desk.removeVisit( came.ULID );
  await desk.remove( rosa.uuid );
  await desk.store.remove( "day_tallies" , "2026-01-03" );
  await bob.sync();
  check( "all of it was sent" , ( await bob.store.sync.pending() ).length === 0 && Object.keys( start.clients ).length === Object.keys( ( await all() ).clients ).length + 2 );
}

async function main() {
  const [ base , site_url , admin_link , user_link , key_file ] = process.argv.slice( 2 );
  if ( !user_link ) throw new Error( "usage: check_closet.js <app url> <website url> <owner login link> <user login link> [file for the key]" );
  let text = "";

  const signIn = async ( page , link ) => {
    let cookie = "";
    const ask = async ( url , options = {} ) => {
      const response = await fetch( base + url , { ...options , headers: { "Content-Type": "application/json" , ...options.headers , Cookie: cookie } } );
      const set = response.headers.getSetCookie().map( ( each ) => each.split( ";" )[ 0 ] );
      if ( set.length ) cookie = set.join( "; " );
      return response;
    };
    await ask( "/api/login" , { method: "POST" , body: JSON.stringify( { credential: decodeURIComponent( link.split( "/login/" ).pop().split( "#" )[ 0 ] ) } ) } );
    const me = await ( await ask( "/api/me" ) ).json();
    if ( !me.authenticated ) throw new Error( "a login link did not work" );
    return { ask , me };
  };

  // One laptop: its own page, so its own clock, and a network to cut.
  const laptop = async ( session , options = {} ) => {
    const page = await load( { Api: { csrfToken: session.me.csrf_token } , Changes: { watch: () => () => {} } , Date: options.Date || Date } );
    const net = { down: false , lose: false };
    const api = new page.ClosetApi( { key: page.ClosetKeys.idOf( options.key || text ) , send: async ( url , init ) => {
      if ( net.down ) throw new Error( "down" );
      const response = await session.ask( url , init );
      if ( net.lose && url.endsWith( "/batch" ) ) { net.lose = false; net.down = true; await response.text(); throw new Error( "lost" ); }
      return response;
    } } );
    api.firstWait = 5;
    api.retries = 0;
    const stores = options.stores || { sync: new page.SyncMemory() , notes: new Kept() };
    const store = new page.ClosetStore( page.ClosetStore.keyIn( options.key || text ) , api , stores );
    await store.start();
    await store.sync.sync();
    const read = async ( id , collection = "clients" ) => { const found = await store.sync.get( collection , id ); return found && found.value.data; };
    const own = new Map();
    const desk = new page.ClosetDesk( { store: store , who: "Tester" , kept: { getItem: ( name ) => own.get( name ) || null , setItem: ( name , value ) => own.set( name , value ) } } );
    return { page , net , api , store , stores , read , desk , sync: () => store.sync.sync() , notes: () => store.notes.list() };
  };

  const first = await load();
  const admin = await signIn( first , admin_link ) , user = await signIn( first , user_link );
  const { DocsSync , DocsCrypto , ClosetStore , ClosetKeys , ClosetVault , ClosetRecords } = first;

  // What api.js has for the closet.
  const post = async ( path , body ) => {
    const response = await admin.ask( path , { method: "POST" , body: JSON.stringify( { ...body , csrf_token: admin.me.csrf_token } ) } );
    const payload = await response.json();
    if ( !response.ok ) throw Object.assign( new Error( payload.error ) , { status: response.status } );
    return payload;
  };
  const calls = {
    startClosetKey: ( locks ) => post( "/api/admin/closet/key" , { locks: locks } ),
    stageClosetKey: ( id , docs ) => post( "/api/admin/closet/key/records" , { key_id: id , docs: docs } ),
    commitClosetKey: ( id ) => post( "/api/admin/closet/key/commit" , { key_id: id } ),
  };
  const made = ClosetKeys.make();
  text = made.token;
  check( "the closet is made" , ( await post( "/api/admin/closet" , { locks: made.locks } ) ).key_id === made.id && made.id === ClosetKeys.idOf( text ) );
  check( "only once" , ( await refused( post( "/api/admin/closet" , { locks: ClosetKeys.make().locks } ) ) ) === "closet_exists" );
  check( "the key is a closet key" , ClosetStore.keyIn( text ) === text );
  check( "a cut key is none" , ClosetStore.keyIn( text.slice( 0 , -9 ) ) === "" && ClosetStore.keyIn( "nonsense" ) === "" );

  let ann = await laptop( user ) , bob = await laptop( admin );
  const family = ( more ) => ( { first_name: "Testina" , last_name: "Sample" , phone: "555-0100" , barcodes: [] , notes: "" , ...more } );

  // Offline on one, then there on the other.
  ann.net.down = true;
  const id = await ann.store.create( "clients" , family() );
  await ann.sync();
  check( "offline" , ( await ann.store.sync.status() ).state === "offline" && ( await ann.read( id ) ).phone === "555-0100" );
  ann.net.down = false;
  await ann.sync();
  await bob.sync();
  check( "there" , DocsSync.same( await bob.read( id ) , family() ) , await bob.store.sync.status() );

  // Different fields: both stay, with nothing to show.
  await ann.store.edit( "clients" , id , ( now ) => ( { ...now , phone: "555-0101" } ) );
  await bob.store.edit( "clients" , id , ( now ) => ( { ...now , notes: "side door" } ) );
  for ( const at of [ ann , bob , ann ] ) await at.sync();
  for ( const at of [ ann , bob ] ) check( "both edits" , DocsSync.same( await at.read( id ) , family( { phone: "555-0101" , notes: "side door" } ) ) , await at.read( id ) );
  check( "no note" , ( await ann.notes() ).length === 0 && ( await bob.notes() ).length === 0 );

  // The same field: the later edit wins, whoever sends last.
  const meet = async ( early , late , name ) => {
    early.net.down = late.net.down = true;
    await early.store.edit( "clients" , id , ( now ) => ( { ...now , phone: name + " early" } ) );
    await new Promise( ( resolve ) => setTimeout( resolve , 20 ) );
    await late.store.edit( "clients" , id , ( now ) => ( { ...now , phone: name + " late" } ) );
    // What each save started by itself ends first, so the test says who sends.
    for ( const at of [ early , late ] ) await at.sync();
    early.net.down = late.net.down = false;
  };
  await meet( ann , bob , "one" );
  for ( const at of [ bob , ann , bob ] ) await at.sync();
  check( "later wins when it was sent first" , ( await ann.read( id ) ).phone === "one late" && ( await bob.read( id ) ).phone === "one late" , await ann.read( id ) );
  let notes = await ann.notes();
  check( "the other is shown" , notes.length === 1 && notes[ 0 ].fields[ 0 ].path === "phone" && notes[ 0 ].fields[ 0 ].dropped === "one early" && notes[ 0 ].fields[ 0 ].kept === "one late" , notes );
  await meet( ann , bob , "two" );
  for ( const at of [ ann , bob , ann ] ) await at.sync();
  check( "later wins when it was sent last" , ( await ann.read( id ) ).phone === "two late" && ( await bob.read( id ) ).phone === "two late" );
  notes = await bob.notes();
  check( "and shown there" , notes.length === 1 && notes[ 0 ].fields[ 0 ].dropped === "two early" , notes );
  await bob.store.notes.remove( notes[ 0 ].key );
  check( "dismissed" , ( await bob.notes() ).length === 0 );
  check( "a note is sealed" , !JSON.stringify( Array.from( ann.stores.notes.rows ) ).includes( "early" ) );

  // A clock an hour fast is put right by the server's.
  class Fast extends Date {
    constructor( ...args ) { if ( args.length ) super( ...args ); else super( Date.now() + 3600000 ); }
    static now() { return Date.now() + 3600000; }
  }
  const cat = await laptop( user , { Date: Fast } );
  check( "the clock is put right" , Math.abs( cat.page.ClosetClock.now() - Date.now() ) < 3000 , cat.page.ClosetClock.now() - Date.now() );
  await meet( cat , bob , "three" );
  await new Promise( ( resolve ) => setTimeout( resolve , 1500 ) );
  await bob.store.edit( "clients" , id , ( now ) => ( { ...now , phone: "three latest" } ) );
  for ( const at of [ cat , bob , cat ] ) await at.sync();
  check( "a fast clock does not win" , ( await cat.read( id ) ).phone === "three latest" , await cat.read( id ) );

  // Settings, on two admins' laptops: the later one whole.
  const dee = await laptop( admin );
  const setting = "check-" + DocsCrypto.newId();
  await dee.store.create( "settings" , { a: 1 , b: 1 } , setting );
  for ( const at of [ dee , bob ] ) await at.sync();
  await dee.store.edit( "settings" , setting , () => ( { a: 2 , b: 1 } ) );
  await new Promise( ( resolve ) => setTimeout( resolve , 20 ) );
  await bob.store.edit( "settings" , setting , () => ( { a: 1 , b: 2 } ) );
  for ( const at of [ dee , bob , dee ] ) await at.sync();
  check( "a setting is whole" , DocsSync.same( await dee.read( setting , "settings" ) , { a: 1 , b: 2 } ) , await dee.read( setting , "settings" ) );

  // A user's change of one is refused.
  await ann.sync();
  await ann.store.edit( "settings" , setting , () => ( { a: 9 , b: 9 } ) );
  await ann.sync();
  await bob.sync();
  const stuck = await ann.store.sync.pending();
  check( "a user changes no setting" , stuck.length === 1 && stuck[ 0 ].error === "admin_only" && DocsSync.same( await bob.read( setting , "settings" ) , { a: 1 , b: 2 } ) , stuck );
  await ann.store.sync.discard( "settings" , setting );
  check( "given up, the admin's is back" , DocsSync.same( await ann.read( setting , "settings" ) , { a: 1 , b: 2 } ) , await ann.read( setting , "settings" ) );

  // Two check-ins of one family on one day, and one barcode twice.
  const visit = { client_id: id , day: "2026-01-02" , at: "2026-01-02T15:00:00Z" , kind: "normal" };
  const other = await bob.store.create( "clients" , family( { first_name: "Other" , barcodes: [ "900001" ] } ) );
  await ann.store.edit( "clients" , id , ( now ) => ( { ...now , barcodes: [ "900001" ] } ) );
  const visits = [ await ann.store.create( "visits" , visit ) , await bob.store.create( "visits" , visit ) ];
  for ( const at of [ ann , bob , ann ] ) await at.sync();
  const doubled = ClosetRecords.doubleVisits( ( await ann.store.list( "visits" ) ).records );
  check( "both check-ins stay, flagged" , visits.every( ( each ) => doubled.has( each ) ) );
  check( "a shared barcode is flagged" , ClosetRecords.sharedBarcodes( ( await ann.store.list( "clients" ) ).records ).has( "900001" ) );

  // A reply lost after the save: it lands once.
  ann.net.lose = true;
  const lost = await ann.store.create( "clients" , family( { first_name: "Lost" } ) );
  await ann.sync();
  check( "it waits for its answer" , ( await ann.store.sync.pending() ).length === 1 );
  ann.net.down = false;
  await ann.sync();
  await bob.sync();
  check( "and lands once" , ( await ann.store.sync.pending() ).length === 0 && ( await bob.read( lost ) ).first_name === "Lost" );

  // A user's delete of a family is refused and holds nothing else back.
  await ann.store.remove( "clients" , lost );
  await ann.store.edit( "clients" , other , ( now ) => ( { ...now , notes: "after" } ) );
  await ann.sync();
  let waiting = await ann.store.sync.pending();
  check( "only an admin deletes a family" , waiting.length === 1 && waiting[ 0 ].error === "admin_only" , waiting );
  await ann.store.sync.discard( "clients" , lost );
  check( "given up, it is back" , ( await ann.read( lost ) ).first_name === "Lost" );
  await bob.sync();
  check( "the rest went" , ( await bob.read( other ) ).notes === "after" );

  // Deleted by the admin while edited elsewhere: it stays deleted, and the
  // edit is shown.
  await bob.store.remove( "clients" , lost );
  await bob.sync();
  await ann.store.edit( "clients" , lost , ( now ) => ( { ...now , notes: "too late" } ) );
  await ann.sync();
  notes = await ann.notes();
  check( "stays deleted" , ( await ann.read( lost ) ) === null && ( await ann.store.sync.pending() ).length === 0 );
  check( "the dropped edit is shown" , notes.some( ( note ) => note.id === lost && note.deleted && note.fields[ 0 ].dropped.notes === "too late" ) , notes );
  check( "an edit of it says so" , ( await refused( ann.store.edit( "clients" , lost , ( now ) => ( { ...now , notes: "x" } ) ) ) ) === "closet_gone" );

  // A record from newer code is shown and never written over.
  await bob.store.sync.put( "clients" , other , { v: 2 , at: ClosetRecords.wrap( 0 ).at , data: family( { first_name: "Newer" } ) } );
  await ann.store.edit( "clients" , other , ( now ) => ( { ...now , notes: "old code" } ) );
  await bob.sync();
  await ann.sync();
  waiting = await ann.store.sync.pending();
  check( "a newer format is left alone" , waiting.length === 1 && waiting[ 0 ].error === "closet_newer" , waiting );
  await ann.store.sync.discard( "clients" , other );
  check( "and cannot be edited" , ( await refused( ann.store.edit( "clients" , other , ( now ) => ( { ...now , notes: "x" } ) ) ) ) === "closet_newer" );

  // The server was restored from a backup: all of it is fetched again, and
  // what waits stays.
  ann.net.down = true;
  const kept = await ann.store.create( "clients" , family( { first_name: "Kept" } ) );
  await ann.store.close();
  await ann.stores.sync.change( async ( tx ) => tx.put( "meta" , "at" , { ...( await tx.get( "meta" , "at" ) ) , feed: "another run" , since: 999999 } ) );
  const again = await laptop( user , { stores: ann.stores } );
  await bob.sync();
  check( "after a restore" , ( await bob.read( kept ) ).first_name === "Kept" && ( await again.read( id ) ) !== null && ( await again.store.sync.pending() ).length === 0 , await again.store.sync.status() );

  await desks( await laptop( user ) , await laptop( admin ) );
  await phones( await laptop( user ) , await laptop( admin ) );
  await links( await laptop( user ) , await laptop( admin ) , site_url );
  await files( await laptop( admin ) , ClosetKeys.make().token );

  // The closet key is replaced while another laptop saves: that is kept too,
  // and only the new key opens or saves anything afterwards.
  const cut = await laptop( admin , { key: ClosetKeys.make().token } );
  check( "some other key" , ( await cut.store.sync.status() ).error === "closet_key_replaced" , await cut.store.sync.status() );
  const dan = await laptop( user ) , eve = await laptop( admin );
  const extra = await eve.store.create( "clients" , family( { first_name: "Extra" } ) );
  await eve.sync();
  const before = ( await eve.store.list( "clients" ) ).records.length;
  const { ClosetKeys: hers } = eve.page;
  hers.firstWait = 5;
  const next = hers.make();
  let meanwhile = "";
  await hers.replace( { store: eve.store , made: next , admin: { ...calls , commitClosetKey: async ( id_next ) => {
    if ( !meanwhile ) {
      meanwhile = await dan.store.create( "clients" , family( { first_name: "Meanwhile" } ) );
      await dan.store.edit( "clients" , id , ( now ) => ( { ...now , notes: "during" } ) );
      await eve.store.remove( "clients" , extra );
      await dan.sync();
      await eve.sync();
    }
    return calls.commitClosetKey( id_next );
  } } } );
  await dan.store.create( "clients" , family( { first_name: "Too late" } ) );
  await dan.sync();
  const told = await dan.store.sync.status();
  check( "the old key is told" , told.state === "error" && told.error === "closet_key_replaced" && told.pending === 1 , told );
  text = next.token;
  ann = await laptop( user );
  bob = await laptop( admin );
  const after = await bob.store.list( "clients" );
  check( "everything opens with the new one" , after.broken === 0 && after.records.length === before && ( await bob.read( meanwhile ) ).first_name === "Meanwhile" && ( await bob.read( id ) ).notes === "during" && ( await bob.read( extra ) ) === null , after );
  await bob.store.edit( "clients" , id , ( now ) => ( { ...now , notes: "after" } ) );
  await bob.sync();
  await ann.sync();
  check( "and work goes on" , ( await ann.read( id ) ).notes === "after" );

  // The PIN.
  const kept_keys = new Kept();
  const vault = new ClosetVault( kept_keys );
  const half = ClosetStore.keyIn( text );
  const started = Date.now();
  await vault.save( half , "0042" );
  const took = Date.now() - started;
  check( "a PIN is 4 digits" , ( await refused( vault.save( half , "42" ) ) ) === "pin_format" && ( await refused( vault.open( "abcd" ) ) ) === "pin_format" );
  check( "the right PIN" , ( await vault.open( "0042" ) ) === half );
  for ( let n = 1; n < ClosetVault.TRIES; n++ ) {
    const error = await vault.open( "9999" ).catch( ( caught ) => caught );
    check( "tries left" , error.code === "pin_wrong" && error.left === ClosetVault.TRIES - n , { n , left: error.left } );
    if ( n === 4 ) { await vault.open( "0042" ); for ( let m = 0; m < n; m++ ) await refused( vault.open( "9999" ) ); }
  }
  check( "the last wrong one erases" , ( await refused( vault.open( "9999" ) ) ) === "pin_erased" && !( await vault.has() ) && ( await refused( vault.open( "0042" ) ) ) === "pin_erased" );
  // A page closed during every check still uses up the tries.
  await vault.save( half , "0042" );
  await kept_keys.update( "key" , ( now ) => ( { ...now , tries: ClosetVault.TRIES } ) );
  check( "a reload wins no try" , ( await refused( vault.open( "0042" ) ) ) === "pin_erased" && !( await vault.has() ) );
  await vault.save( half , "0042" );

  // Tidy up.
  await bob.sync();
  for ( const each of visits ) await bob.store.remove( "visits" , each );
  for ( const each of [ id , other , kept , meanwhile ] ) await bob.store.remove( "clients" , each );
  await bob.store.remove( "settings" , setting );
  await bob.sync();
  check( "tidied up" , ( await bob.store.sync.pending() ).length === 0 , await bob.store.sync.pending() );

  if ( key_file ) fs.writeFileSync( key_file , text + "\n" , { mode: 0o600 } );
  if ( failed ) throw new Error( failed + " failed" );
  console.log( "ok: offline, merged, flagged, refused, restored, checked in and locked out (PIN " + took + " ms)" );
}

main().then( () => process.exit( 0 ) , ( error ) => {
  console.error( error );
  process.exit( 1 );
} );
