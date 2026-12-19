// The closet's browser scripts in Node, without a page, for check_closet.js
// and make_closet_key.js. As in E2EEDB's scripts/check_docs_sync.js.
const fs = require( "fs" );
const path = require( "path" );
const vm = require( "vm" );

const root = path.join( __dirname , ".." , "static" );

async function load( more = {} ) {
  const module_object = { instantiateWasm() { module_object.onAbort( "no WebAssembly" ); return {}; } };
  const page = { libsodium_mod: module_object , crypto: require( "crypto" ).webcrypto , TextDecoder , console , AbortController , setTimeout , clearTimeout , setInterval , clearInterval , ...more };
  page.self = page;
  page.window = page;
  vm.createContext( page );
  const Bytes = vm.runInContext( "Uint8Array" , page );
  page.TextEncoder = class { encode( text ) { return new Bytes( Buffer.from( text , "utf8" ) ); } };
  const run = ( file , ...names ) => vm.runInContext( fs.readFileSync( path.join( root , file ) , "utf8" ) + names.map( ( name ) => "\nglobalThis." + name + " = " + name + ";" ).join( "" ) , page , { filename: file } );
  // sodium.js takes a window for a browser's; it finds its own way without.
  delete page.window;
  run( "vendor/sodium.js" );
  run( "js/closet/docs_crypto.js" , "DocsCrypto" );
  run( "js/closet/docs_client.js" , "DocsClient" );
  run( "js/closet/docs_api.js" , "DocsApi" );
  run( "js/closet/docs_sync.js" , "DocsSync" , "SyncMemory" );
  run( "js/closet/vault.js" , "ClosetVault" , "VaultStore" );
  run( "js/closet/records.js" , "ClosetClock" , "ClosetRecords" , "ClosetNotes" );
  run( "js/closet/sync.js" , "ClosetApi" , "ClosetStore" );
  await page.sodium.ready;
  page.DocsCrypto.sodium = page.sodium;
  return page;
}

module.exports = { load };
