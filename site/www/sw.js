// Keeps the website on the phone, so a family's code opens at the desk without
// a signal. The network comes first, and the copy when it does not answer soon.
// The server fills in the release and the files (site/files.go).
const CACHE = "closet-site-{{release}}";
const FILES = "{{files}}";
const WAIT_MS = 3000;

self.addEventListener( "install" , ( event ) => {
  event.waitUntil( caches.open( CACHE ).then( ( cache ) => cache.addAll( FILES.map( ( path ) => new Request( path , { cache: "reload" } ) ) ) ).then( () => self.skipWaiting() ) );
} );

self.addEventListener( "activate" , ( event ) => {
  event.waitUntil( caches.keys().then( ( names ) => Promise.all( names.filter( ( name ) => name !== CACHE ).map( ( name ) => caches.delete( name ) ) ) ).then( () => self.clients.claim() ) );
} );

// What is after the "#" is never part of a request, so one copy of the first
// page serves every family. Scripts and styles are kept by their version, so a
// page never gets those of another release.
self.addEventListener( "fetch" , ( event ) => {
  const { request } = event;
  const url = new URL( request.url );
  if ( request.method !== "GET" || url.origin !== self.location.origin ) return;
  const path = [ url.pathname + url.search , url.pathname ].find( ( each ) => FILES.includes( each ) );
  if ( path ) event.respondWith( answer( event , path ) );
} );

async function answer( event , path ) {
  const kept = await ( await caches.open( CACHE ) ).match( path );
  const fresh = fetch( event.request ).then( ( response ) => ( response.ok || !kept ? response : kept ) );
  if ( !kept ) return fresh;
  const late = new Promise( ( resolve ) => setTimeout( () => resolve( kept ) , WAIT_MS ) );
  return Promise.race( [ fresh.catch( () => kept ) , late ] );
}
