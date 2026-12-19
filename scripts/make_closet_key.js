#!/usr/bin/env node
// Sets up the closet's side of E2EEDB, once for each closet: a master key,
// the collection "closet" with its four collections, and an access key
// limited to them. PLAN.md, "Keys and PIN".
//
//   echo <login link> | node scripts/make_closet_key.js <e2eedb url> <output file> [days]
//
// The login link is for the E2EEDB account that will hold the records: an
// ordinary one, used for nothing else. E2EEDB makes keys only for a signed-in
// browser, so this signs in with the link, which spends it, and signs out
// again. Both keys go to the output file, which only its owner can read, and
// are never printed. Keep the master key offline, in two places.
const fs = require( "fs" );
const path = require( "path" );
const { load } = require( "./closet_page.js" );

const COLLECTIONS = [ "clients" , "visits" , "day_tallies" , "settings" ];

async function main() {
  const [ base , out , days = "400" ] = process.argv.slice( 2 );
  if ( !out ) throw new Error( "usage: echo <login link> | make_closet_key.js <e2eedb url> <output file> [days]" );
  const credential = fs.readFileSync( 0 , "utf8" ).trim().split( "/login/" ).pop();
  // Made first and never overwritten: a key that is not saved is lost.
  const file = fs.openSync( out , "wx" , 0o600 );

  const { DocsCrypto , DocsClient , DocsApi } = await load();
  let cookie = "" , csrf_token = "";
  const send = async ( url , options = {} ) => {
    const response = await fetch( url , { ...options , headers: { ...options.headers , Cookie: cookie } , redirect: "error" } );
    const set = response.headers.getSetCookie().map( ( each ) => each.split( ";" )[ 0 ] );
    if ( set.length ) cookie = set.join( "; " );
    return response;
  };
  const api = new DocsApi( { base: base , fetch: send , body: () => ( csrf_token ? { csrf_token: csrf_token } : {} ) } );
  await api.post( "/api/login" , { credential: decodeURIComponent( credential ) } );
  const me = await api.get( "/api/me" );
  csrf_token = me.csrf_token;

  const client = new DocsClient( { api: api , ask: async () => true } );
  await client.folders.refresh();
  if ( client.folders.get( "closet" ) ) throw new Error( "this account already has a closet" );
  const text = DocsCrypto.generateKey();
  client.key = DocsCrypto.parseKey( text );
  const master = "master key: " + text + "\n";
  fs.writeSync( file , "E2EEDB " + base + ", account " + me.display_name + "\n" + master );
  fs.fsyncSync( file );

  const closet = await client.keyFor( "closet" , true );
  for ( const id of COLLECTIONS ) {
    const made = await client.newLock( id , "closet" );
    await api.createCollection( { id: id , name: id , parent: "closet" , lock: made.lock } );
  }
  const minted = await api.post( "/api/keys" , { name: "Masters Closet" , role: "user" , expires_in_days: Number( days ) , scope: { collection: "closet" , access: "write" } } );
  const expires = new Date( Date.now() + Number( days ) * 24 * 3600 * 1000 ).toISOString().slice( 0 , 10 );
  fs.writeSync( file , "access key: " + DocsCrypto.makeToken( minted.credential , closet ) + "\naccess key expires: " + expires + "\n" );
  fs.closeSync( file );
  await api.post( "/api/logout" , {} );
  console.log( "ok: wrote " + path.resolve( out ) + "; the access key expires " + expires );
}

main().then( () => process.exit( 0 ) , ( error ) => {
  console.error( error.message );
  process.exit( 1 );
} );
