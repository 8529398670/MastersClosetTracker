// Keeps the app's pages for opening without a network. Served as /sw.js with
// three lines put in front (server/routes/service_worker.go):
//
//   RELEASE  a name made from the content of every file below
//   FILES    { path: SHA-256 } of everything a page loads
//   SCREENS  the paths that are the app's screens
//
// A page and its scripts always come from one release. The page is asked for
// from the network first, then, after WAIT_MS, from the copy here; whichever
// it was names its release in X-Closet-Release, and its scripts then come
// from that release's copy, or from the network if there is none.
//
// Nothing from the API is ever kept but the page's own text (/api/language),
// and no page with a credential in its address is touched at all.
const WAIT_MS = 2500;
const PREFIX = "closet-release-";
// Which release each open page is from. Kept in a cache, because the browser
// stops this worker whenever it likes.
const CLIENTS = "closet-clients";
const PAGE = "/";
const HEADER = "X-Closet-Release";

self.addEventListener( "install" , ( event ) => {
  event.waitUntil( keep().then( () => self.skipWaiting() ) );
} );

self.addEventListener( "activate" , ( event ) => {
  event.waitUntil( tidy().then( () => self.clients.claim() ) );
} );

self.addEventListener( "fetch" , ( event ) => {
  const request = event.request;
  const url = new URL( request.url );
  if ( request.method !== "GET" || url.origin !== self.location.origin ) return;
  if ( request.mode === "navigate" ) {
    if ( SCREENS.includes( url.pathname.replace( /\/+$/ , "" ) || "/" ) ) event.respondWith( page( event ) );
    return;
  }
  if ( Object.prototype.hasOwnProperty.call( FILES , url.pathname ) && event.clientId ) event.respondWith( file( event , url.pathname ) );
} );

// All of it or none: a release deployed half way through does not match its
// hashes, and the browser tries again later.
async function keep() {
  const cache = await caches.open( PREFIX + RELEASE );
  try {
    const answer = await fetch( PAGE , { cache: "no-store" } );
    if ( !answer.ok || answer.headers.get( HEADER ) !== RELEASE ) throw new Error( "another release" );
    await cache.put( PAGE , answer );
    await Promise.all( Object.entries( FILES ).map( async ( [ path , hash ] ) => {
      const response = await fetch( path , { cache: "no-store" } );
      if ( !response.ok ) throw new Error( path );
      const digest = new Uint8Array( await crypto.subtle.digest( "SHA-256" , await response.clone().arrayBuffer() ) );
      if ( Array.from( digest , ( byte ) => byte.toString( 16 ).padStart( 2 , "0" ) ).join( "" ) !== hash ) throw new Error( path );
      await cache.put( path , response );
    } ) );
  } catch ( error ) {
    await caches.delete( PREFIX + RELEASE );
    throw error;
  }
}

// Lets go of releases no open page uses, and of pages that are closed.
async function tidy() {
  const notes = await caches.open( CLIENTS );
  const used = new Set( [ PREFIX + RELEASE ] );
  const open = new Set( ( await self.clients.matchAll( { includeUncontrolled: true , type: "window" } ) ).map( ( client ) => client.id ) );
  for ( const request of await notes.keys() ) {
    if ( open.has( new URL( request.url ).searchParams.get( "id" ) ) ) used.add( PREFIX + await ( await notes.match( request ) ).text() );
    else await notes.delete( request );
  }
  for ( const name of await caches.keys() ) if ( name.startsWith( PREFIX ) && !used.has( name ) ) await caches.delete( name );
}

const noteFor = ( id ) => "/closet-client?id=" + encodeURIComponent( id );

async function page( event ) {
  const asked = fetch( event.request );
  asked.catch( () => {} );
  const late = new Promise( ( resolve ) => setTimeout( resolve , WAIT_MS ) );
  let answer = null;
  try { answer = await Promise.race( [ asked , late ] ) || null; } catch ( error ) { /* no network */ }
  // A redirect is the server's to make. Any other answer without a release is
  // not this app: a wifi sign-in page, or a proxy's own error.
  const ours = answer && ( answer.type === "opaqueredirect" || answer.headers.get( HEADER ) );
  if ( !ours ) {
    const cache = await caches.open( PREFIX + RELEASE );
    answer = ( await cache.match( PAGE ) ) || answer || await asked;
  }
  const release = answer.headers.get( HEADER );
  if ( release && event.resultingClientId ) await ( await caches.open( CLIENTS ) ).put( noteFor( event.resultingClientId ) , new Response( release ) );
  return answer;
}

async function file( event , path ) {
  const note = await ( await caches.open( CLIENTS ) ).match( noteFor( event.clientId ) );
  if ( note ) {
    const name = PREFIX + await note.text();
    if ( await caches.has( name ) ) {
      const kept = await ( await caches.open( name ) ).match( path );
      if ( kept ) return kept;
    }
  }
  return fetch( event.request );
}
