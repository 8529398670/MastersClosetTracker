#!/usr/bin/env node
// Runs the closet's rules, search and spreadsheets on every case in
// testdata/rules and compares them with what the Go app answered. It needs no
// server.
//
//   node scripts/check_rules.js
const fs = require( "fs" );
const path = require( "path" );
const { loadRules } = require( "./closet_page.js" );

const { ClosetDays , ClosetText , ClosetRules , ClosetSettings , ClosetIndex , ClosetExport , ClosetLanguages , ClosetLook } = loadRules();

// Go writes an empty list as null and no time as the year 1, where records
// here have [] and "". A saved ticket has no "again": it only ever was false.
const LISTS = new Set( [ "barcodes" , "authorized_aliases" , "family_members" , "check_ins" , "history" , "rows" ] );
function clean( value , name ) {
  if ( value === null && LISTS.has( name ) ) return [];
  if ( value === "0001-01-01T00:00:00Z" ) return "";
  if ( Array.isArray( value ) ) return value.map( ( each ) => ( each === null && name === "rows" ? [] : clean( each ) ) );
  if ( value === null || typeof value !== "object" ) return value;
  return Object.fromEntries( Object.entries( value ).filter( ( [ key ] ) => name !== "ticket" || key !== "again" ).map( ( [ key , each ] ) => [ key , clean( each , key ) ] ) );
}

// The same whatever the order of an object's names.
function text( value ) {
  return JSON.stringify( value , ( _ , each ) => ( each && typeof each === "object" && !Array.isArray( each ) ? Object.fromEntries( Object.entries( each ).sort( ( [ a ] , [ b ] ) => ( a < b ? -1 : 1 ) ) ) : each ) );
}

const visits = ( list ) => list.map( ( entry ) => ( { id: entry.ID , data: ClosetRules.visit( entry.Visit ) } ) );
const ids = ( list ) => list.map( ( each ) => each.id );
const family = ( record ) => ClosetRules.family( record );
// Cells as a spreadsheet reader gives them: text, without the empty end.
const grid = ( sheets ) => sheets.map( ( sheet ) => ( { sheet: sheet.name , rows: sheet.rows.map( ( row ) => {
  const cells = row.map( String );
  while ( cells.length && cells[ cells.length - 1 ] === "" ) cells.pop();
  return cells;
} ) } ) );

let index = null , now = "" , about = null;
const rules = {
  fold: ( input ) => ClosetText.fold( input ),
  levenshtein: ( input ) => ClosetText.distance( input[ 0 ] , input[ 1 ] ),
  names: ( [ first , middle , last ] ) => {
    const record = ClosetRules.normalize( family( { identity: { first_name: first , middle_name: middle , last_name: last } } ) );
    return { first: record.identity.first_name , middle: record.identity.middle_name , last: record.identity.last_name , name: ClosetRules.name( record ) , username: ClosetRules.username( record ) , search_tokens: ClosetRules.searchWords( record ) };
  },
  derived_barcode: ( input ) => ClosetRules.derivedBarcode( input.id , ( code ) => input.taken.includes( code ) ),
  day_label: ( input ) => ClosetDays.label( input ),
  parse_day: ( input ) => ( { day: ClosetDays.parse( input ) , ok: ClosetDays.parse( input ) !== "" } ),

  normalize: ( input ) => ClosetRules.normalize( family( input ) ),
  clamp_family: ( input ) => {
    const record = ClosetRules.clamp( family( input.client ) , input.max , input.existing_size );
    return { members: record.family_members.length , family_size: record.family_size };
  },
  auto_verify: ( input ) => ClosetRules.autoVerify( family( { verified: input.verified , identity: { address: { zipcode: input.zipcode } } } ) , input.setting ).verified,
  stored_record: ( input ) => family( input ),
  stamp_barcodes: ( input ) => ClosetRules.barcodeDates( input.barcodes , input.previous , input.now ),
  compare: ( input ) => ClosetRules.compare( family( input.a ) , family( input.b ) , input.threshold ),

  day_key: ( input ) => ClosetDays.key( input.at , input.time_zone ),
  cooloff: ( input ) => ClosetRules.cooloff( visits( input.history ) , input.now , input.cooloff_days , input.time_zone ),
  balance: ( input ) => ClosetRules.balance( visits( input.history ) , input.family_size , input.allowance , input.now , input.cooloff_days , input.time_zone ),
  shopping_visit: ( input ) => {
    const ticket = ClosetRules.cleanTicket( input.request , input.default_clothing );
    return { cleaned: ticket , visit: ClosetRules.shoppingVisit( { ...input , ticket: ticket , zone: input.time_zone } ) };
  },
  day_totals: ( input ) => ClosetRules.dayTotals( visits( input.entries ) , new Map( Object.entries( input.tallies ) ) ).map( ( row ) => ( { Day: row.day , Count: row.count , ShoppedFor: row.shopped_for , ManualShoppedFor: row.manual_shopped_for } ) ),
  setting: ( input ) => {
    try { return { ok: true , value: ClosetSettings.read( input.path , input.value ) }; } catch ( error ) { if ( !error.code ) throw error; return { ok: false , value: null }; }
  },

  // Every case after this one is about its records.
  records: ( _ , data ) => {
    now = data.now;
    index = new ClosetIndex( {
      families: data.clients.map( ( each ) => ( { id: each.id , data: each.record } ) ),
      visits: data.visits.map( ( each ) => ( { id: each.ID , data: each.Visit } ) ),
      tallies: Object.entries( data.tallies ).map( ( [ day , tally ] ) => ( { id: day , data: tally } ) ),
      values: ClosetSettings.values( new Map( Object.entries( data.settings ) ) ),
    } );
    about = { now: now , max_family_size: index.values.max_family_size , zipcode: index.values.auto_verify_zipcode , taken: ( code ) => index.barcodeTaken( code ) };
    if ( index.broken ) throw new Error( index.broken + " records were not read" );
    return data;
  },
  search: ( input ) => ids( index.search( input.query , input.limit ) ),
  by_barcode: ( input ) => ids( index.byBarcode( input ) ),
  recent: ( input ) => index.recent( input ).map( ( row ) => index.summary( row.family ) ),
  days: () => index.days().map( ( row ) => ( { ...index.dayRow( row ) , check_ins: [] } ) ),
  day: ( input ) => index.day( input ).map( ( visit ) => index.checkInView( visit ) ),
  first_visits: ( input ) => index.firstVisits( input ),
  family_view: ( input ) => {
    const { modified_date: _ , modified_time: __ , ...user } = index.familyView( input , now );
    return { outcome: index.standing( input , now ).outcome , user: user };
  },
  similar: ( input ) => ids( index.similar( input ) ).sort(),
  // The cases list members by id.
  duplicates: () => index.duplicates().map( ( group ) => ( { members: group.map( ( each ) => ( { id: each.family.id , reasons: each.reasons } ) ).sort( ( a , b ) => ( a.id < b.id ? -1 : 1 ) ) } ) ),
  barcode_rows: () => index.barcodeRows(),
  // The Go app's day sheets end with the visit's id. The family's came after.
  export_history: () => grid( ClosetExport.history( index , index.days() , now ) ).map( ( sheet , at ) => ( at ? { ...sheet , rows: sheet.rows.map( ( row ) => row.slice( 0 , ClosetExport.DAY_HEADERS.indexOf( "Client ID" ) ) ) } : sheet ) ),
  export_barcodes: () => grid( ClosetExport.barcodes( index , now ) ),
  merge: ( input ) => {
    const record = ClosetRules.merge( index.family( input.keep ).data , input.others.map( ( id ) => index.family( id ).data ) , about );
    const rows = Array.from( index.families.values() ).filter( ( each ) => !input.others.includes( each.id ) ).map( ( each ) => ( each.id === input.keep ? { id: each.id , data: { ...record , merged_from: input.others } } : each ) );
    const merged = new ClosetIndex( { families: rows , visits: Array.from( index.visits.values() ) , values: index.values } );
    return { record: record , visits: ids( merged.visitsOf( input.keep ) ) , families_left: merged.families.size };
  },
};

async function main() {
  const folder = path.join( __dirname , ".." , "testdata" , "rules" );
  let failed = 0 , passed = 0;
  const seen = new Set();
  for ( const file of [ "text" , "records" , "visits" , "settings" , "closet" ] ) {
    for ( const each of JSON.parse( fs.readFileSync( path.join( folder , file + ".json" ) , "utf8" ) ).cases ) {
      seen.add( each.function );
      const want = text( clean( each.want ) );
      let got;
      try { got = text( await rules[ each.function ]( clean( each.input ) , clean( each.want ) ) ); } catch ( error ) { got = String( error.stack ); }
      if ( got === want ) { passed += 1; continue; }
      failed += 1;
      if ( failed <= 10 ) console.error( "FAIL " + each.function + ": " + each.name + "\n  want " + want.slice( 0 , 1500 ) + "\n  got  " + got.slice( 0 , 1500 ) );
    }
  }
  // Every number on a ticket stands in parentheses, in every language.
  ClosetLanguages.list.forEach( ( { code , ticket } ) => Object.entries( ticket ).forEach( ( [ name , phrase ] ) => {
    if ( !phrase.includes( "%d" ) ? ![ "clothing_items" , "pants_limit" , "family_size" , "total_items" , "guest" ].includes( name ) || phrase === "" : phrase.includes( "( %d )" ) ) return;
    failed += 1;
    console.error( "FAIL ticket wording: " + code + " " + name + ": " + phrase );
  } ) );
  // How the QR codes look (look.js).
  const check = ( name , ok , more ) => {
    if ( ok ) return;
    failed += 1;
    console.error( "FAIL " + name + ( more === undefined ? "" : " " + JSON.stringify( more ) ) );
  };
  const refused = ( path , value ) => { try { ClosetSettings.read( path , value ); return ""; } catch ( error ) { return error.code || String( error ); } };
  const same = ( a , b ) => JSON.stringify( a ) === JSON.stringify( b );
  check( "the default look" , same( ClosetLook.of( ClosetSettings.values( new Map() ) ) , ClosetLook.DEFAULT ) );
  check( "a look is checked" , refused( "qr.color" , "#ffe14d" ) === "closet_setting_color" && refused( "qr.color" , "red" ) === "closet_setting_color" && refused( "qr.dots" , "stars" ) === "closet_setting_choice" && refused( "qr.picture" , "https://example.org/a.png" ) === "closet_setting_picture" && refused( "qr.color" , "#1d4ed8" ) === "" );
  const odd = ClosetLook.read( { center: "none" , color: "#ffffff" , dots: 3 , picture: "https://example.org/a.png" , corners: "square" , more: "x" } );
  check( "a look from elsewhere" , same( odd , { ...ClosetLook.DEFAULT , center: "none" , corners: "square" } ) && ClosetLook.read( null ).center === "icon" && ClosetLook.read( { center: "cross" } ).center === "icon" , odd );
  for ( let count = 21; count <= 177; count += 4 ) for ( const aspect of [ 0.05 , 0.2 , 0.375 , 98 / 107 , 1 , 2 , 5 , 20 ] ) for ( const level of [ "M" , "Q" ] ) {
    const [ across , down ] = ClosetLook.hole( count , aspect , level );
    check( "the hole for the picture" , across > 0 && across % 2 === 1 && down % 2 === 1 && across <= count - 14 && down <= count - 14 && across * down <= 0.4 * ClosetLook.LOSS[ level ] * count * count && ClosetLook.lost( count , level , across , down ) <= 0.8 , [ count , aspect , level , across , down ] );
  }
  // The blocks are the ones that vendor/qrcode.js makes: [ how many , codewords , of them data ] , ...
  const source = fs.readFileSync( path.join( __dirname , ".." , "static" , "vendor" , "qrcode.js" ) , "utf8" );
  const table = source.slice( source.indexOf( "RS_BLOCK_TABLE = [" ) );
  const rows = [ ...table.slice( 0 , table.indexOf( "];" ) ).matchAll( /^\s*\[([\d, ]+)\]/gm ) ].map( ( [ , row ] ) => row.split( "," ).map( Number ) );
  check( "the versions" , rows.length === 160 , rows.length );
  for ( let version = 1; version <= 40; version += 1 ) for ( const [ level , at ] of [ [ "M" , 1 ] , [ "Q" , 2 ] ] ) {
    const row = rows[ ( version - 1 ) * 4 + at ];
    let blocks = 0 , total = 0;
    for ( let each = 0; each < row.length; each += 3 ) { blocks += row[ each ]; total += row[ each ] * row[ each + 1 ]; }
    check( "the blocks" , ClosetLook.BLOCKS[ level ][ version - 1 ] === blocks && ClosetLook.CORRECTION[ level ][ version - 1 ] === row[ 1 ] - row[ 2 ] && ClosetLook.codewords( version * 4 + 17 ).total === total , [ version , level ] );
  }

  const unused = Object.keys( rules ).filter( ( name ) => !seen.has( name ) );
  if ( failed || unused.length ) throw new Error( failed + " of " + ( failed + passed ) + " cases differ" + ( unused.length ? "; no cases for " + unused.join( ", " ) : "" ) );
  console.log( "ok: " + passed + " cases as the Go app answered them" );
}

main().catch( ( error ) => { console.error( error.message ); process.exit( 1 ); } );
