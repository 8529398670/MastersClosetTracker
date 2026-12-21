// Whether the print helper (cmd/client) runs on this computer: a mark beside
// its command on Account, and one in the top bar when it has stopped. The top
// bar only watches in a browser where the helper has answered before, so other
// computers and phones never see it.
const PrintHelper = {
  storageKey: "closet-print-helper",
  EVERY_MS: 60 * 1000,
  // While the command was just copied, until the helper answers.
  SOON_MS: 3 * 1000,
  SOON_FOR_MS: 5 * 60 * 1000,
  WAIT_MS: 4 * 1000,

  running: null, // null: not asked yet
  misses: 0,
  soonUntil: 0,

  init() {
    if ( this.bound ) return;
    this.bound = true;
    Dom.onPress( Dom.get( "client-check" ) , () => this.check() );
    Dom.onPress( Dom.get( "client-forget" ) , () => this.forget() );
    window.setInterval( () => { if ( this.used() && !document.hidden ) this.check(); } , this.EVERY_MS );
    document.addEventListener( "visibilitychange" , () => { if ( this.used() && !document.hidden ) this.check(); } );
    this.paint();
    this.start();
  },

  // Chrome asks whether a site may reach this computer. Opening a page must
  // not raise that, so without an answer yet it waits for a press.
  async start() {
    if ( this.used() || await this.permission() !== "prompt" ) this.check();
  },

  // What the browser says about reaching this computer: "granted", "denied",
  // "prompt", or "" when it has no such question.
  async permission() {
    for ( const name of [ "loopback-network" , "local-network-access" ] ) {
      try {
        return ( await navigator.permissions.query( { name: name } ) ).state;
      } catch ( error ) {
        // Not a permission this browser knows.
      }
    }
    return "";
  },

  used() {
    try { return window.localStorage.getItem( this.storageKey ) === "1"; } catch ( error ) { return false; }
  },

  forget() {
    try { window.localStorage.removeItem( this.storageKey ); } catch ( error ) { /* nothing was kept */ }
    this.running = null;
    this.paint();
  },

  async check() {
    let answered = false;
    const ended = new AbortController();
    const timer = window.setTimeout( () => ended.abort() , this.WAIT_MS );
    try {
      answered = ( await fetch( ClosetPrinter.HELPER + "/health" , { signal: ended.signal , credentials: "omit" , cache: "no-store" } ) ).ok;
    } catch ( error ) {
      // Nothing answers.
    }
    window.clearTimeout( timer );
    this.running = answered;
    this.misses = answered ? 0 : this.misses + 1;
    if ( answered ) {
      this.soonUntil = 0;
      try { window.localStorage.setItem( this.storageKey , "1" ); } catch ( error ) { /* only for this page, then */ }
    }
    this.paint();
    // It is gone for a moment while it updates itself: asked again before the
    // top bar says so.
    if ( !answered && this.misses === 1 && this.used() ) window.setTimeout( () => this.check() , 5 * 1000 );
  },

  // The command was copied: the mark turns by itself once it is installed.
  expect() {
    const watching = this.soonUntil > Date.now();
    this.soonUntil = Date.now() + this.SOON_FOR_MS;
    if ( watching || this.running ) return;
    const ask = async () => {
      if ( this.soonUntil <= Date.now() ) return;
      await this.check();
      if ( !this.running ) window.setTimeout( ask , this.SOON_MS );
    };
    ask();
  },

  paint() {
    const stopped = this.running === false && this.used();
    const state = this.running ? "running" : stopped ? "stopped" : this.running === false ? "absent" : "unknown";
    const mark = Dom.get( "client-state" );
    mark.className = "badge " + ( { running: "text-bg-success" , stopped: "text-bg-warning" }[ state ] || "text-bg-secondary" );
    Dom.text( mark , I18n.get( "account.client_state_" + state ) );
    Dom.show( Dom.get( "client-check" ) , !this.running );
    Dom.show( Dom.get( "client-stopped" ) , stopped );
    Dom.show( Dom.get( "helper-bar" ) , stopped && this.misses > 1 );
  },
};
