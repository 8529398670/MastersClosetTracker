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
run( "rules.js" , "ClosetRules" );
run( "phone_code.js" , "PhoneCode" );
run( "pass.js" , "ClosetPass" );
run( "presignup.js" , "Presignup" );
const { PhoneCode , ClosetPass , Presignup } = page;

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
  check( "recognized" , PhoneCode.is( code ) && PhoneCode.started( "mc2" ) && !PhoneCode.is( "MC1Z-ABC" ) && !Presignup.is( code ) );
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
    check( "a link comes back whole" , same( ( await PhoneCode.openLink( info , BARCODE , key.public ) ).sheet , each ) );
    const link = ClosetPass.code( "https://example.org" , BARCODE , 12 , info );
    check( "the desk still finds the barcode" , ClosetPass.barcode( link ) === BARCODE + "-12" && ClosetPass.barcode( link.toLowerCase() ) === BARCODE + "-12" , link );
    check( "its address is in capitals" , link.startsWith( "HTTPS://EXAMPLE.ORG/#" + BARCODE + "-12." ) , link );
    console.log( "link " + link.length + " letters, code " + ( await PhoneCode.seal( { sheet: each , barcode: BARCODE , edit: "00ff10a2b3c4" } , key.public ) ).length );
  }
  const info = await PhoneCode.sealLink( sheet , BARCODE , key.public );
  const less = await PhoneCode.openLink( await PhoneCode.sealLink( sheet , BARCODE , key.public , { minimal: true , edit: "00ff10a2b3c4" } ) , BARCODE , key.public );
  check( "a minimal link" , same( Object.keys( less.sheet ).sort() , PhoneCode.MINIMAL.slice().sort() ) && less.sheet[ "identity.last_name" ] === "Sample" && less.sheet[ "identity.middle_name" ] === "" && less.sheet.family_members[ 0 ].age === 38 && less.edit === "00ff10a2b3c4" , less );
  check( "not for another barcode" , ( await refused( () => PhoneCode.openLink( info , "9123456780" , key.public ) ) ) === "closet_bad_code" );
  check( "not for another website" , ( await refused( () => PhoneCode.openLink( info , BARCODE , other.public ) ) ) === "closet_bad_code" );
  check( "plain links as before" , ClosetPass.code( "https://example.org" , "Ab1" , 3 ) === "https://example.org/#Ab1-3" && ClosetPass.barcode( "https://example.org/p#Ab1" ) === "Ab1" && ClosetPass.barcode( "https://example.org/about" ) === "" );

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

  // ---- codes from the old website ----
  const list = [ "Maria" , "" , "Sample" , "937-555-0142" , "" , [ "" , "" , "" , "" , "45424" ] , "es" , [ [ 9 , "f" , 0 ] ] ];
  const plain = PhoneCode.toBase32( Buffer.from( JSON.stringify( list ) ) ) , small = PhoneCode.toBase32( require( "zlib" ).deflateRawSync( JSON.stringify( list ) ) );
  for ( const old of [ "MC1P-" + plain , "MC1Z-" + small ] ) {
    const record = await Presignup.read( old );
    check( "an old sign-up code" , record.identity.last_name === "Sample" && record.family_members[ 0 ].age === 9 , record );
  }

  console.log( failed ? failed + " failed" : "ok" );
  process.exit( failed ? 1 : 0 );
} )();
