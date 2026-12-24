#!/usr/bin/env node
// Checks the codes between a family's phone and the desk (phone_code.js), with
// invented families. It needs no server.
//
//   node scripts/check_phone_code.js
const fs = require( "fs" );
const path = require( "path" );
const vm = require( "vm" );

// Only this page's own globals, as in a browser.
const page = vm.createContext( { crypto: require( "crypto" ).webcrypto , TextEncoder , TextDecoder , Uint8Array , CompressionStream , DecompressionStream , Blob , btoa , atob , structuredClone } );
const run = ( file , name ) => vm.runInContext( fs.readFileSync( path.join( __dirname , ".." , "static/js/closet" , file ) , "utf8" ) + "\nglobalThis." + name + " = " + name + ";" , page , { filename: file } );
vm.runInContext( fs.readFileSync( path.join( __dirname , "../static/vendor/qrcode.js" ) , "utf8" ) + "\nglobalThis.qrcode = qrcode;" , page );
run( "look.js" , "ClosetLook" );
run( "rules.js" , "ClosetRules" );
run( "phone_code.js" , "PhoneCode" );
run( "pass.js" , "ClosetPass" );
const { PhoneCode , ClosetPass } = page;

let failed = 0;
function check( name , ok , more ) {
  if ( ok ) return;
  failed += 1;
  console.error( "FAIL " + name + ( more === undefined ? "" : " " + JSON.stringify( more ) ) );
}
const same = ( a , b ) => JSON.stringify( a ) === JSON.stringify( b );
const refused = async ( run ) => { try { await run(); return ""; } catch ( error ) { return error.code || String( error ); } };

const family = ( people , more = {} ) => ( {
  identity: { first_name: "Maria" , middle_name: "" , last_name: "Sample" , address: { street_number: "123" , street_name: "Maple St" , city: "Dayton" , state: "OH" , zipcode: "45424" } },
  phone_number: "937-555-0142" , email_address: "maria.sample@example.com" , language: "es" , ticket_name: "last" , family_size: people,
  family_members: Array.from( { length: people - 1 } , ( _ , at ) => ( at ? { age: ( at * 5 ) % 18 , sex: at % 2 ? "female" : "male" , spouse: false } : { age: 38 , sex: "male" , spouse: true } ) ),
  ...more,
} );
const BARCODE = "9123456789";

( async () => {
  const key = await PhoneCode.makeKey() , other = await PhoneCode.makeKey();
  check( "a key" , PhoneCode.validKey( key.public ) && !PhoneCode.validKey( key.public.slice( 1 ) ) && !PhoneCode.validKey( "" ) );

  // ---- a sign-up ----
  const sheet = PhoneCode.sheet( family( 4 ) );
  const code = await PhoneCode.seal( { sheet: sheet } , key.public );
  const read = await PhoneCode.open( code , key );
  check( "a sign-up comes back whole" , same( { ...PhoneCode.sheet( {} ) , ...read.sheet } , sheet ) && read.barcode === "" , read );
  check( "a sign-up fills the form" , same( PhoneCode.sheet( PhoneCode.record( read.sheet ) ) , sheet ) );
  check( "typed in small letters" , ( await PhoneCode.open( " " + code.toLowerCase() + "\n" , key ) ).sheet.email_address === sheet.email_address );
  check( "recognized" , PhoneCode.is( code ) && PhoneCode.started( "mc2" ) && !PhoneCode.is( "9123456789" ) );
  check( "nothing readable in it" , !Buffer.from( PhoneCode.fromBase32( code.slice( 4 ) ) ).toString( "latin1" ).includes( "Sample" ) );
  check( "never the same code twice" , code !== await PhoneCode.seal( { sheet: sheet } , key.public ) );

  // ---- changes ----
  const before = PhoneCode.sheet( family( 4 ) );
  const after = { ...before , "identity.address.city": "Huber Heights" , email_address: "" , "identity.last_name": "SAMPLE " };
  const changes = PhoneCode.changes( before , after );
  check( "only what changed" , same( Object.keys( changes ).sort() , [ "email_address" , "identity.address.city" ] ) , changes );
  const change = await PhoneCode.open( await PhoneCode.seal( { sheet: changes , barcode: BARCODE , edit: "00ff10a2b3c4" } , key.public ) , key );
  check( "a change knows whose and which" , change.barcode === BARCODE && change.edit === "00ff10a2b3c4" , change );
  check( "cleared is not unchanged" , change.sheet.email_address === "" && !( "phone_number" in change.sheet ) , change );
  const nobody = await PhoneCode.open( await PhoneCode.seal( { sheet: { family_members: [] } , barcode: BARCODE } , key.public ) , key );
  check( "a family with nobody else" , same( nobody.sheet , { family_members: [] } ) , nobody );

  // ---- every way to write a phone number, a zip code or an age ----
  for ( const text of [ "937-555-0142" , "9375550142" , "(937) 555-0142" , "+1 937-555-0142" , "037-555-0142" , "0000000000" , "" , "٠١٢" ] ) {
    const { sheet: got } = await PhoneCode.open( await PhoneCode.seal( { sheet: { phone_number: text } } , key.public ) , key );
    check( "phone " + text , got.phone_number === text , got );
  }
  for ( const text of [ "45424" , "01234" , "45424-1234" , "K1A 0B1" , "" ] ) {
    const { sheet: got } = PhoneCode.unpack( PhoneCode.pack( { sheet: { "identity.address.zipcode": text } } ) );
    check( "zip " + text , got[ "identity.address.zipcode" ] === text , got );
  }
  const people = [ -1 , 0 , 1 , 17 , 18 , 130 ].flatMap( ( age ) => [ "" , "male" , "female" ].flatMap( ( sex ) => [ true , false ].map( ( spouse ) => ( { age: age , sex: sex , spouse: spouse } ) ) ) );
  check( "every kind of person" , same( PhoneCode.unpack( PhoneCode.pack( { sheet: { family_members: people } } ) ).sheet.family_members , people ) );

  // ---- a link, from the desk ----
  const large = PhoneCode.sheet( family( 20 , { email_address: "maximiliana.alexandria.samplefernandez@longexample.org" , phone_number: "+1 937-555-0142",
    identity: { first_name: "Maximiliana-Alexandria" , middle_name: "Guadalupe Esperanza" , last_name: "Sample-Fernández de la Invented" , address: { street_number: "123456" , street_name: "North Meadowbrook Crossing Boulevard Building 12 Apartment 2145" , city: "West Carrollton City" , state: "Ohio" , zipcode: "45424-1234" } } } ) );
  for ( const each of [ sheet , large , PhoneCode.sheet( {} ) ] ) {
    const info = await PhoneCode.sealLink( each , BARCODE , key.public );
    check( "a link comes back whole" , same( PhoneCode.sheet( PhoneCode.record( ( await PhoneCode.openLink( info , BARCODE , key.public ) ).sheet ) ) , each ) );
    const link = ClosetPass.code( "https://example.org" , BARCODE , 12 , info );
    const sent = ClosetPass.code( "https://example.org" , BARCODE , 0 , info , true );
    check( "a link for a phone has its own mark" , sent === "HTTPS://EXAMPLE.ORG/#" + BARCODE + "/" + info && ClosetPass.barcode( sent ) === BARCODE , sent );
    check( "the desk still finds the barcode" , ClosetPass.barcode( link ) === BARCODE + "-12" && ClosetPass.barcode( link.toLowerCase() ) === BARCODE + "-12" , link );
    check( "its address is in capitals" , link.startsWith( "HTTPS://EXAMPLE.ORG/#" + BARCODE + "-12." ) , link );
    console.log( "ticket " + ClosetPass.code( "https://example.org" , BARCODE , 12 , await PhoneCode.sealTicket( each , BARCODE , key.public ) ).length + " letters, link " + sent.length + ", code " + ( await PhoneCode.seal( { sheet: each , barcode: BARCODE , edit: "00ff10a2b3c4" } , key.public ) ).length );
  }
  const info = await PhoneCode.sealLink( sheet , BARCODE , key.public );
  check( "not for another barcode" , ( await refused( () => PhoneCode.openLink( info , "9123456780" , key.public ) ) ) === "closet_bad_code" );
  check( "not for another website" , ( await refused( () => PhoneCode.openLink( info , BARCODE , other.public ) ) ) === "closet_bad_code" );
  check( "plain links" , ClosetPass.code( "https://example.org" , "Ab1" , 3 ) === "https://example.org/#Ab1-3" && ClosetPass.barcode( "https://example.org/#Ab1" ) === "Ab1" && ClosetPass.barcode( "https://example.org/about" ) === "" );

  // ---- on a ticket ----
  const ticket = await PhoneCode.sealTicket( sheet , BARCODE , key.public );
  check( "the closet opens a ticket" , same( { ...PhoneCode.sheet( {} ) , ...await PhoneCode.openTicket( ticket , BARCODE , key ) } , sheet ) );
  // All that the website and a phone have is the public half.
  check( "the website cannot" , ( await refused( () => PhoneCode.openLink( ticket , BARCODE , key.public ) ) ) === "closet_bad_code" && ( await refused( () => PhoneCode.openTicket( ticket , BARCODE , null ) ) ) === "closet_no_website_key" );
  check( "nor another closet, nor with another barcode" , ( await refused( () => PhoneCode.openTicket( ticket , BARCODE , other ) ) ) === "closet_bad_code" && ( await refused( () => PhoneCode.openTicket( ticket , "9123456780" , key ) ) ) === "closet_bad_code" );
  check( "nothing readable on it" , !Buffer.from( PhoneCode.fromBase32( ticket ) ).toString( "latin1" ).includes( "Sample" ) );
  check( "it is no code from a phone" , ( await refused( () => PhoneCode.open( "MC2-" + PhoneCode.toBase32( PhoneCode.splitTicket( ticket ).closed ) , key ) ) ) === "closet_bad_code" );
  const small = await PhoneCode.sealTicket( sheet , BARCODE , key.public , { sealed: PhoneCode.MINIMAL , edit: "00ff10a2b3c4" } );
  const less = await PhoneCode.openTicket( small , BARCODE , key );
  check( "a minimal ticket" , same( Object.keys( less ).sort() , PhoneCode.MINIMAL.filter( ( name ) => name !== "identity.middle_name" ).sort() ) && less.family_members[ 0 ].age === 38 , less );
  check( "a phone can tell what was answered" , PhoneCode.splitTicket( small.toLowerCase() ).edit === "00ff10a2b3c4" && PhoneCode.splitTicket( ticket ).edit === "" && PhoneCode.splitTicket( "A" ).edit === "" );
  check( "and read nothing" , ( await PhoneCode.readTicket( ticket , BARCODE , key.public ) ).told === null );

  // ---- the part of it that a phone can read ----
  const some = { ...sheet , email_address: "" };
  for ( const sealed of [ [] , PhoneCode.paths() ] ) {
    const both = await PhoneCode.sealTicket( some , BARCODE , key.public , { sealed: sealed , readable: PhoneCode.MINIMAL , edit: "00ff10a2b3c4" } );
    const { edit , told , rest } = await PhoneCode.readTicket( both.toLowerCase() , BARCODE , key.public );
    check( "a phone reads its part" , edit === "00ff10a2b3c4" && told.sheet[ "identity.first_name" ] === "Maria" && told.sheet.language === "es" && same( told.sheet.family_members , sheet.family_members ) && told.sheet.family_size === 4 , told );
    check( "nothing on file is empty, not missing" , told.sheet[ "identity.middle_name" ] === "" && told.sheet.email_address === "" , told );
    const kept = [ "phone_number" , ...[ "street_number" , "street_name" , "city" , "state" , "zipcode" ].map( ( name ) => "identity.address." + name ) ];
    check( "what it cannot read it only hears of" , same( told.on_file.slice().sort() , kept.sort() ) && kept.every( ( path ) => !( path in told.sheet ) ) && !/Dayton|0142|Maple|45424/.test( JSON.stringify( told ) ) , told );
    check( "no name on tickets to choose" , !( "ticket_name" in told.sheet ) );
    check( "not for another barcode or website" , ( await PhoneCode.readTicket( both , "9123456780" , key.public ) ).told === null && ( await PhoneCode.readTicket( both , BARCODE , other.public ) ).told === null );
    check( "nor as a link from the desk" , ( await refused( () => PhoneCode.openLink( PhoneCode.toBase32( PhoneCode.splitTicket( both ).open ) , BARCODE , key.public ) ) ) === "closet_bad_code" );
    check( "what the phone keeps has no readable part" , sealed.length ? PhoneCode.splitTicket( rest ).open.length === 0 && ( await PhoneCode.readTicket( rest , BARCODE , key.public ) ).told === null && ( await PhoneCode.openTicket( rest , BARCODE , key ) ).phone_number === "937-555-0142" : rest === "" , rest );
  }
  const naming = await PhoneCode.readTicket( await PhoneCode.sealTicket( { ...some , ticket_name: "" } , BARCODE , key.public , { sealed: [] , readable: [ ...PhoneCode.MINIMAL , "ticket_name" ] } ) , BARCODE , key.public );
  check( "a name on tickets to choose, not chosen yet" , naming.told.sheet.ticket_name === "" , naming );
  for ( const each of [ sheet , large ] ) console.log( "ticket with both parts " + ClosetPass.code( "https://example.org" , BARCODE , 12 , await PhoneCode.sealTicket( each , BARCODE , key.public , { readable: PhoneCode.MINIMAL } ) ).length + " letters, only the readable " + ClosetPass.code( "https://example.org" , BARCODE , 12 , await PhoneCode.sealTicket( each , BARCODE , key.public , { sealed: [] , readable: PhoneCode.MINIMAL } ) ).length );

  // ---- a link on a ticket ----
  const secret = await PhoneCode.linkSecret( key.private , "family-1" , 0 );
  check( "every laptop makes the same secret" , PhoneCode.SECRET.test( secret ) && secret === await PhoneCode.linkSecret( key.private , "family-1" , 0 ) );
  const strangers = await Promise.all( [ [ key , "family-2" , 0 ] , [ key , "family-1" , 1 ] , [ other , "family-1" , 0 ] ].map( ( [ of , id , round ] ) => PhoneCode.linkSecret( of.private , id , round ) ) );
  check( "another family, a new code and another closet have their own" , new Set( [ secret , ...strangers ] ).size === 4 );
  const keys = await PhoneCode.linkKeys( secret ) , wrong = await PhoneCode.linkKeys( strangers[ 1 ] );
  check( "the server's id is not the secret" , /^[0-9a-f]{32}$/.test( keys.id ) && keys.id !== PhoneCode.hex( PhoneCode.fromBase32( secret ) ) );
  const least = await PhoneCode.sealCard( keys , some , { readable: PhoneCode.MINIMAL , barcode: BARCODE , edit: "00ff10a2b3c4" } );
  const seen = await PhoneCode.openCard( keys , least.card );
  check( "a minimal card" , seen.sheet[ "identity.first_name" ] === "Maria" && same( seen.sheet.family_members , sheet.family_members ) && seen.sheet.email_address === "" && seen.barcode === BARCODE && seen.edit === "00ff10a2b3c4" && !seen.all , seen );
  check( "without phone, email or address" , seen.on_file.includes( "phone_number" ) && !( "phone_number" in seen.sheet ) && !/Dayton|0142|Maple|45424/.test( JSON.stringify( seen ) ) , seen );
  const most = await PhoneCode.openCard( keys , ( await PhoneCode.sealCard( keys , sheet , { readable: PhoneCode.paths() , barcode: BARCODE } ) ).card );
  check( "a whole card" , most.all && same( PhoneCode.sheet( PhoneCode.record( most.sheet ) ) , sheet ) && !most.on_file.length , most );
  const twin = await PhoneCode.sealCard( keys , some , { readable: PhoneCode.MINIMAL , barcode: BARCODE , edit: "00ff10a2b3c4" } );
  check( "the same card has the same mark" , twin.mark === least.mark && twin.card !== least.card && ( await PhoneCode.sealCard( keys , { ...some , language: "en" } , { readable: PhoneCode.MINIMAL , barcode: BARCODE , edit: "00ff10a2b3c4" } ) ).mark !== least.mark );
  const hinted = await PhoneCode.sealCard( keys , sheet , { readable: PhoneCode.MINIMAL , barcode: BARCODE , hints: true } );
  const hinting = await PhoneCode.openCard( keys , hinted.card );
  check( "a card with hints" , same( hinting.hints , { phone_number: "•••-•••-0142" , email_address: PhoneCode.hint( "email_address" , sheet.email_address ) , ...Object.fromEntries( [ [ "street_number" , "1•••" ] , [ "street_name" , "M•••" ] , [ "city" , "D•••" ] , [ "state" , "OH" ] , [ "zipcode" , "454••" ] ].map( ( [ name , hint ] ) => [ "identity.address." + name , hint ] ) ) } ) , hinting.hints );
  check( "and nothing more" , !hinting.all && hinting.on_file.length === 7 && !( "phone_number" in hinting.sheet ) && !/Dayton|555|Maple|45424|example/.test( JSON.stringify( hinting ) ) , hinting );
  const named = { ...sheet , "identity.middle_name": "Consuelo" };
  const unnamed = await PhoneCode.openCard( keys , ( await PhoneCode.sealCard( keys , named , { readable: PhoneCode.MINIMAL.filter( ( path ) => !PhoneCode.NAMES.includes( path ) ) , barcode: BARCODE , hints: true } ) ).card );
  check( "hints of the names" , PhoneCode.NAMES.every( ( path ) => !( path in unnamed.sheet ) && unnamed.on_file.includes( path ) && unnamed.hints[ path ] === named[ path ][ 0 ] + "•••" ) && PhoneCode.NAMES.every( ( path ) => !JSON.stringify( unnamed ).includes( named[ path ] ) ) && unnamed.sheet.language === sheet.language , unnamed );
  check( "no hints unless asked" , same( seen.hints , {} ) && ( await PhoneCode.sealCard( keys , sheet , { readable: PhoneCode.MINIMAL , barcode: BARCODE } ) ).mark !== hinted.mark );
  for ( const [ path , value , hint ] of [
    [ "phone_number" , "(937) 555-0142" , "•••-•••-0142" ] , [ "phone_number" , "937-555-0142 ext. 77" , "•••-•••-0142" ] , [ "phone_number" , "555-0142" , "•••-0142" ] , [ "phone_number" , "0142" , "•••" ],
    [ "email_address" , "maria@gmail.com" , "m•••@g•••.com" ] , [ "email_address" , "m@mail.example.co.uk" , "m•••@m•••.uk" ] , [ "email_address" , "maria at gmail" , "•••" ] , [ "email_address" , "maria@gmail" , "•••" ],
    [ "identity.address.zipcode" , "45424-1234" , "454••" ] , [ "identity.address.zipcode" , "4542" , "•••" ] , [ "identity.address.state" , "Ohio" , "O•••" ] , [ "identity.address.city" , "Örebro" , "Ö•••" ] , [ "identity.address.city" , "😀x" , "😀•••" ],
  ] ) check( "the hint of " + value , PhoneCode.hint( path , value ) === hint , PhoneCode.hint( path , value ) );
  const closed = await PhoneCode.closeFields( keys , { phone_number: "937-555-0199" } , key.public );
  const kept_edit = await PhoneCode.sealEdit( keys , { sheet: { language: "en" } , edit: "00ff10a2b3c5" , closed: [ closed ] } );
  const by_phone = await PhoneCode.openEdit( keys , kept_edit ) , by_desk = await PhoneCode.readEdit( keys , kept_edit , key );
  check( "an edit, for another phone" , by_phone.sheet.language === "en" && !( "phone_number" in by_phone.sheet ) && by_phone.closed.length === 1 && by_phone.edit === "00ff10a2b3c5" , by_phone );
  check( "and for the desk" , by_desk.sheet.language === "en" && by_desk.sheet.phone_number === "937-555-0199" , by_desk );
  check( "a closed part of another closet is left out" , !( "phone_number" in ( await PhoneCode.readEdit( keys , kept_edit , other ) ).sheet ) );
  for ( const [ name , of ] of [ [ "the wrong link" , wrong ] , [ "another id" , { ...keys , id: wrong.id } ] ] ) check( name + " opens nothing" , ( await refused( () => PhoneCode.openCard( of , least.card ) ) ) === "closet_bad_code" && ( await refused( () => PhoneCode.openEdit( of , kept_edit ) ) ) === "closet_bad_code" );
  check( "a card is no edit" , ( await refused( () => PhoneCode.openEdit( keys , least.card ) ) ) === "closet_bad_code" );
  const short = ClosetPass.code( "https://example.org" , BARCODE , 12 , { link: secret } );
  check( "a ticket's link" , short === "HTTPS://EXAMPLE.ORG/#." + secret + "-12" && same( ClosetPass.secret( short.toLowerCase() ) , { secret: secret , number: 12 } ) && ClosetPass.secret( ClosetPass.code( "https://example.org" , "" , 0 , { link: secret } ) ).number === 0 , short );
  check( "it is no barcode, and a barcode is no link" , ClosetPass.barcode( short ) === "" && ClosetPass.secret( "https://example.org/#" + BARCODE ) === null );
  // Every ninth length, which still has every version.
  const versions = ( center , small ) => new Set( Array.from( { length: 122 } , ( _ , at ) => ClosetPass.version( ClosetPass.layout( "A".repeat( at * 9 + 20 ) , { center: center } , small ) ) ) );
  const plain = versions( "none" ) , icon = versions( "icon" ) , picture = versions( "picture" );
  check( "the lengths have every version" , Array.from( { length: 21 } , ( _ , at ) => at + 2 ).every( ( each ) => plain.has( each ) ) , [ ...plain ] );
  check( "the app's icon is never in version 7" , !icon.has( 7 ) && icon.has( 6 ) && icon.has( 8 ) );
  check( "their own picture never covers a mark" , ![ ...picture ].some( ( each ) => ClosetPass.marked( each ) ) && picture.has( 14 ) );
  check( "a ticket's code is no larger for a picture" , same( [ ...versions( "picture" , true ) ] , [ ...plain ] ) );
  const squares = ( text ) => ClosetPass.layout( text ).getModuleCount();
  const inside = ClosetPass.code( "https://example.org" , BARCODE , 12 , await PhoneCode.sealTicket( sheet , BARCODE , key.public , { sealed: [] , readable: PhoneCode.MINIMAL } ) );
  check( "a link's code is smaller" , squares( short ) < squares( inside ) );
  console.log( "a link's code is " + squares( short ) + " squares across, with their info inside " + squares( inside ) );

  // ---- what must be refused ----
  check( "no key here" , ( await refused( () => PhoneCode.open( code , null ) ) ) === "closet_no_website_key" );
  check( "the key of another closet" , ( await refused( () => PhoneCode.open( code , other ) ) ) === "closet_bad_code" );
  for ( const at of [ 6 , 30 , 80 , code.length - 3 ] ) {
    const broken = code.slice( 0 , at ) + ( code[ at ] === "A" ? "B" : "A" ) + code.slice( at + 1 );
    check( "damaged at " + at , ( await refused( () => PhoneCode.open( broken , key ) ) ) === "closet_bad_code" );
  }
  for ( const text of [ "" , "MC2-" , "MC2-A" , code.slice( 0 , 40 ) , code.slice( 0 , -8 ) , "MC2-" + "A".repeat( 20000 ) ] ) check( "not a code" , ( await refused( () => PhoneCode.open( text , key ) ) ) === "closet_bad_code" , text.slice( 0 , 20 ) );
  // Anyone can make a code, so a well sealed one can still hold anything.
  const forge = async ( bytes ) => {
    const { pack } = PhoneCode;
    PhoneCode.pack = () => bytes;
    try { return await PhoneCode.seal( {} , key.public ); } finally { PhoneCode.pack = pack; }
  };
  for ( const bytes of [ [ 10 , 200 ] , [ 10 ] , [ 13 , 1 , 2 ] , [ 255 , 255 , 255 , 255 , 255 , 255 , 255 , 255 , 1 ] , [ 122 , 2 , 1 , 200 ] , [ 10 , 2 , 255 , 254 ] ] ) {
    check( "forged " + bytes , ( await refused( async () => PhoneCode.open( await forge( new Uint8Array( bytes ) ) , key ) ) ) === "closet_bad_code" );
  }
  const bomb = await forge( new Uint8Array( 1024 * 1024 ) ).catch( () => "" );
  check( "a huge one" , !bomb || ( await refused( () => PhoneCode.open( bomb , key ) ) ) === "closet_bad_code" );
  const long = await PhoneCode.open( await forge( PhoneCode.pack( { sheet: { "identity.first_name": "x".repeat( 5000 ) } } ) ) , key );
  check( "long texts are cut" , long.sheet[ "identity.first_name" ].length === 200 );
  const newer = await PhoneCode.open( await forge( new Uint8Array( [ 160 , 6 , 7 , 10 , 1 , 65 ] ) ) , key );
  check( "a field it does not know" , same( newer.sheet , { "identity.first_name": "A" } ) , newer );

  console.log( failed ? failed + " failed" : "ok" );
  process.exit( failed ? 1 : 0 );
} )();
