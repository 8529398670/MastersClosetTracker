// Opening the app without the server: the service worker that keeps the
// page's files (static/service_worker.js, served as /sw.js), and who was
// signed in here last.
const Offline = {
  storageKey: "closet-me",
  // How long starting waits for /api/me when there is somebody remembered.
  waitMs: 6000,
  registration: null,

  // Only a browser that holds the closet key needs the app offline.
  // The laptop client keeps the pages itself.
  async register() {
    if ( ClosetClient.on || !( "serviceWorker" in navigator ) || this.registration ) return;
    try {
      this.registration = await navigator.serviceWorker.register( "/sw.js" , { updateViaCache: "none" } );
    } catch ( error ) {
      console.error( error );
    }
  },

  // Answers once the newest release is on this laptop, so that moving the
  // page onto it (fresh.js) cannot leave half of it missing. False when it
  // could not be kept; the next reply from the server asks again.
  async ready() {
    if ( ClosetClient.on ) return ClosetClient.releaseReady();
    if ( !this.registration ) return true;
    try {
      await this.registration.update();
    } catch ( error ) {
      return false;
    }
    const worker = this.registration.installing;
    if ( !worker ) return true;
    return new Promise( ( resolve ) => {
      worker.addEventListener( "statechange" , () => {
        if ( worker.state === "activated" ) resolve( true );
        if ( worker.state === "redundant" ) resolve( false );
      } );
    } );
  },

  // What /api/me said, less what only a live session needs.
  remember( me ) {
    const kept = Object.assign( {} , me );
    delete kept.csrf_token;
    delete kept.login_link;
    delete kept.announcement;
    try { window.localStorage.setItem( this.storageKey , JSON.stringify( kept ) ); } catch ( error ) { /* no offline start, then */ }
  },

  remembered() {
    try {
      return JSON.parse( window.localStorage.getItem( this.storageKey ) );
    } catch ( error ) {
      return null;
    }
  },

  forget() {
    try { window.localStorage.removeItem( this.storageKey ); } catch ( error ) { /* nothing was kept */ }
  },

  // Whether error means there was no answer, rather than an answer of no.
  away( error ) {
    return error.status === undefined || error.status >= 500;
  },

  // /api/me, not waited for longer than waitMs when the page can start
  // without it.
  async me() {
    const asked = Api.me();
    if ( !this.remembered() ) return asked;
    asked.catch( () => {} );
    return Promise.race( [ asked , new Promise( ( resolve , reject ) => {
      window.setTimeout( () => reject( new Error( I18n.get( "errors.network" ) ) ) , this.waitMs );
    } ) ] );
  },
};
