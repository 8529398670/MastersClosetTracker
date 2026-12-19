#!/usr/bin/env node
// Runs the closet's browser scripts against a running app and its E2EEDB, as
// several laptops would, and checks the PIN lockout. Only for a test closet:
// it saves and deletes invented families.
//
//   node scripts/check_closet.js <app url> <login link of an admin> <login link of a user>
//
// The closet's key is read from stdin: an access key or the key half of a
// link. It must already be set up in the app (Closet key screen), or be a
// whole access key, which the admin then sets up.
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

async function main() {
  const [ base , admin_link , user_link ] = process.argv.slice( 2 );
  if ( !user_link ) throw new Error( "usage: check_closet.js <app url> <admin login link> <user login link>  (the closet key on stdin)" );
  const text = fs.readFileSync( 0 , "utf8" ).trim();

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
    const api = new page.ClosetApi( { scope: options.scope || session.me.scope , send: async ( url , init ) => {
      if ( net.down ) throw new Error( "down" );
      const response = await session.ask( url , init );
      if ( net.lose && url.endsWith( "/batch" ) ) { net.lose = false; net.down = true; await response.text(); throw new Error( "lost" ); }
      return response;
    } } );
    api.firstWait = 5;
    api.retries = 0;
    const stores = options.stores || { sync: new page.SyncMemory() , notes: new Kept() };
    const store = new page.ClosetStore( page.ClosetStore.keyHalf( text ) , api , stores );
    await store.start();
    await store.sync.sync();
    const read = async ( id , collection = "clients" ) => { const found = await store.sync.get( collection , id ); return found && found.value.data; };
    return { page , net , api , store , stores , read , sync: () => store.sync.sync() , notes: () => store.notes.list() };
  };

  const first = await load();
  const admin = await signIn( first , admin_link ) , user = await signIn( first , user_link );
  const { DocsSync , DocsCrypto , ClosetStore , ClosetVault , ClosetRecords } = first;
  const token = DocsCrypto.parseToken( text );
  check( "the key is a closet key" , ClosetStore.keyHalf( text ) !== "" );
  check( "the key half has no API key" , !Buffer.from( ClosetStore.keyHalf( text ).split( "." )[ 1 ] , "base64url" ).toString().includes( token.api_key ) || token.api_key === "relay" );
  check( "a cut key is none" , ClosetStore.keyHalf( text.slice( 0 , -9 ) ) === "" && ClosetStore.keyHalf( "nonsense" ) === "" );
  if ( token.api_key !== "relay" ) {
    const saved = await admin.ask( "/api/admin/closet/key" , { method: "POST" , body: JSON.stringify( { api_key: token.api_key , csrf_token: admin.me.csrf_token } ) } );
    check( "the admin sets it up" , saved.status === 200 , await saved.json() );
  }

  const ann = await laptop( user ) , bob = await laptop( admin );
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

  // Settings: the later one whole.
  const setting = "check-" + DocsCrypto.newId();
  await ann.store.create( "settings" , { a: 1 , b: 1 } , setting );
  for ( const at of [ ann , bob ] ) await at.sync();
  await ann.store.edit( "settings" , setting , () => ( { a: 2 , b: 1 } ) );
  await new Promise( ( resolve ) => setTimeout( resolve , 20 ) );
  await bob.store.edit( "settings" , setting , () => ( { a: 1 , b: 2 } ) );
  for ( const at of [ ann , bob , ann ] ) await at.sync();
  check( "a setting is whole" , DocsSync.same( await ann.read( setting , "settings" ) , { a: 1 , b: 2 } ) , await ann.read( setting , "settings" ) );

  // Two check-ins of one family on one day, and one barcode twice.
  const visit = { client: id , date: "2026-01-02" , time: "10:00" };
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

  // A page of another instance reaches nothing.
  const stray = await laptop( user , { scope: "AnotherOne12" } );
  const status = await stray.store.sync.status();
  check( "another instance" , status.state === "error" && status.error === "closet_other_instance" , status );

  // The PIN.
  const kept_keys = new Kept();
  const vault = new ClosetVault( "scope" , kept_keys );
  const half = ClosetStore.keyHalf( text );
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
  await kept_keys.update( "key:scope" , ( now ) => ( { ...now , tries: ClosetVault.TRIES } ) );
  check( "a reload wins no try" , ( await refused( vault.open( "0042" ) ) ) === "pin_erased" && !( await vault.has() ) );
  await vault.save( half , "0042" );
  check( "another instance's vault does not open it" , ( await refused( new ClosetVault( "other" , { update: ( name , change ) => kept_keys.update( "key:scope" , change ) , get: () => null } ).open( "0042" ) ) ) === "pin_wrong" );

  // Tidy up.
  await bob.sync();
  for ( const each of visits ) await bob.store.remove( "visits" , each );
  for ( const each of [ id , other , kept ] ) await bob.store.remove( "clients" , each );
  await bob.store.remove( "settings" , setting );
  await bob.sync();
  check( "tidied up" , ( await bob.store.sync.pending() ).length === 0 , await bob.store.sync.pending() );

  if ( failed ) throw new Error( failed + " failed" );
  console.log( "ok: offline, merged, flagged, refused, restored and locked out (PIN " + took + " ms)" );
}

main().then( () => process.exit( 0 ) , ( error ) => {
  console.error( error );
  process.exit( 1 );
} );
