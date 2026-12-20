// Whether this page came from the laptop client (cmd/client), which serves
// the closet's pages on this computer and passes calls on to the server with
// the laptop's own sign-in. Without it, the page is the server's own and the
// browser keeps the offline copy itself (offline.js, sync.js).
const ClosetClient = {
  ORIGIN: "http://127.0.0.1:5961",
  on: window.location.origin === "http://127.0.0.1:5961",

  // Answers once the client holds the server's newest release, so that a
  // reload cannot land on half of one. False when it could not get it.
  async releaseReady() {
    try {
      const response = await fetch( "/local/release/ready" , { method: "POST" , cache: "no-store" } );
      return response.ok && ( await response.json() ).ready === true;
    } catch ( error ) {
      return false;
    }
  },

  // ---- what it holds while the closet is unlocked (cmd/client/held.go) ----
  // The closet key, so that a page opened or reloaded meanwhile needs no PIN,
  // and the records already opened, so they are not decrypted again. Only in
  // its memory, and gone when the closet locks.

  pending: [],
  timer: 0,

  // keepalive, for what must reach it as the page closes, is only for small
  // bodies: browsers refuse more than 64 KB.
  async call( path , body , keepalive = false ) {
    const response = await fetch( path , body === undefined ? { cache: "no-store" } : { method: "POST" , cache: "no-store" , keepalive: keepalive , headers: { "Content-Type": "application/json" } , body: JSON.stringify( body ) } );
    if ( !response.ok ) throw new Error( "client_refused" );
    return response.json();
  },

  // The key it holds, or "".
  async held() {
    try {
      return ( await this.call( "/local/held" ) ).token || "";
    } catch ( error ) {
      return "";
    }
  },

  // Gives it the key, and takes back the records it opened before; from then
  // on, what sync opens is passed on to it.
  async hold( token , sync ) {
    try {
      await this.call( "/local/held" , { token: token } );
      const { texts } = await this.call( "/local/held/texts" );
      texts.forEach( ( [ body , text ] ) => sync.remember( body , text ) );
    } catch ( error ) {
      // It opens them again itself.
    }
    const remember = sync.remember.bind( sync );
    sync.remember = ( body , text ) => {
      remember( body , text );
      this.pending.push( [ body , text ] );
      if ( this.pending.length >= 2000 ) this.flush();
      else if ( !this.timer ) this.timer = window.setTimeout( () => this.flush() , 1000 );
    };
  },

  flush() {
    window.clearTimeout( this.timer );
    this.timer = 0;
    const texts = this.pending;
    this.pending = [];
    for ( let at = 0; at < texts.length; at += 2000 ) this.call( "/local/held/texts" , { texts: texts.slice( at , at + 2000 ) } ).catch( () => {} );
  },

  lock() {
    window.clearTimeout( this.timer );
    this.timer = 0;
    this.pending = [];
    return this.call( "/local/held/lock" , {} , true ).catch( () => {} );
  },

  // Someone is using the closet here.
  used() {
    this.call( "/local/held/used" , {} ).catch( () => {} );
  },

  // The page is still open. A client that was restarted is given the key
  // again.
  async seen( token ) {
    try {
      if ( !( await this.call( "/local/held/seen" , {} ) ).held && token ) await this.call( "/local/held" , { token: token } );
    } catch ( error ) {
      // Not running now.
    }
  },
};
