// What this phone keeps of a family. None of it can be read by the website's
// server: it gets the barcode and the two encrypted codes back for cookies
// (site/keep.go), and what a link holds, sealed with a key it does not get.
const Phone = {
  KEYS: {
    // Their barcode number.
    pass: "mct-pass",
    // The encrypted code for the desk: a sign-up, or changes.
    code: "mct-code",
    // The family's details from their ticket that only the closet can open. The
    // phone shows them with the barcode. Never the part it can read itself: this
    // goes to the server for a cookie.
    ticket: "mct-ticket",
    // The secret of the link on their ticket (PhoneCode.linkSecret). With it
    // there is no code or ticket: the closet app keeps what the family may see
    // and what they changed.
    link: "mct-link",
    // What the code for the desk says, to go on editing it: { sheet , edit , sign_up }.
    // With a link, what they changed: { sheet , edit , closed , unsent , after }.
    // closed: parts from their other phones that only the desk can read. after:
    // the change of theirs before it, while this one is unsent.
    draft: "mct-draft",
    // Their details as far as this phone knows them, from their ticket, "Send to
    // phone" or what was typed here: { sheet , on_file }. The sheet (PhoneCode)
    // has only the fields it knows, empty where the closet has nothing. on_file:
    // the others that the closet has. With a link, all: whether it shows every
    // field, and hints: { path: hint } of some that are on file.
    known: "mct-known",
    // Whether it last showed the QR code or the barcode.
    shown: "mct-pass-mode",
  },
  // For this visit, in a browser that keeps nothing.
  memory: {},

  // The website key, or "" without one, when there is no form.
  key: document.querySelector( 'meta[name="website-key"]' ).content,

  get( name ) {
    const key = this.KEYS[ name ];
    let found = this.memory[ key ];
    // Set or removed on this page, whatever the cookie says.
    if ( found !== undefined ) return found;
    try { found = window.localStorage.getItem( key ); } catch ( error ) { /* keeps nothing */ }
    if ( !found && [ "pass" , "code" , "ticket" ].includes( name ) ) found = this.cookie( key );
    return found || "";
  },

  set( name , value ) {
    const key = this.KEYS[ name ];
    this.memory[ key ] = value;
    // Not left to the server, which a phone without a signal cannot ask.
    if ( !value ) document.cookie = key + "=; Max-Age=0; Path=/; Secure; SameSite=Strict";
    try {
      if ( value ) window.localStorage.setItem( key , value );
      else window.localStorage.removeItem( key );
    } catch ( error ) { /* for this visit */ }
  },

  read( name ) {
    try { return JSON.parse( this.get( name ) ); } catch ( error ) { return null; }
  },

  known() { return { sheet: {} , on_file: [] , ...this.read( "known" ) }; },

  knows( sheet , on_file ) {
    this.set( "known" , JSON.stringify( { sheet: sheet , on_file: on_file.filter( ( path ) => !( path in sheet ) ) } ) );
  },

  cookie( key ) {
    const [ , value ] = new RegExp( "(?:^|; )" + key + "=([A-Za-z0-9-]+)" ).exec( document.cookie ) || [];
    return value || "";
  },

  // Asks the server to set the cookies again, for another 400 days.
  async keep() {
    const pass = this.get( "pass" ) , code = this.get( "code" ) , ticket = this.get( "ticket" );
    if ( !pass && !code ) return;
    try {
      await fetch( "/keep" , { method: "POST" , headers: { "Content-Type": "application/json" } , body: JSON.stringify( { pass: pass , code: code , ticket: ticket } ) , keepalive: true } );
    } catch ( error ) { /* offline: next time */ }
  },

  forget() {
    Object.keys( this.KEYS ).forEach( ( name ) => this.set( name , "" ) );
  },

  // ---- a link from a ticket, /#<barcode>.<info>, or the desk, /#<barcode>/<info>

  // Takes it out of the address. Answers whether it could be read; null
  // without one.
  async take() {
    let text = window.location.hash.slice( 1 );
    if ( !text ) return null;
    window.history.replaceState( null , "" , "/" );
    try { text = decodeURIComponent( text ); } catch ( error ) { return false; }
    const [ , secret ] = /^\.([A-Z2-7]{26})(?:-[1-9]\d{0,5})?$/i.exec( text.trim() ) || [];
    if ( secret ) {
      if ( secret.toUpperCase() !== this.get( "link" ) ) {
        this.forget();
        this.set( "link" , secret.toUpperCase() );
      }
      return true;
    }
    const [ , held , mark , info ] = /^([A-Za-z0-9-]{1,32})(?:([./])([A-Za-z2-7]+))?$/.exec( text.trim() ) || [];
    if ( !held ) return false;
    // A code that brings its own details takes the link's place.
    if ( info && this.get( "link" ) ) this.forget();
    if ( mark === "/" ) {
      this.belong( held );
      // Sealed for a website key from before, it still has their barcode.
      const found = await PhoneCode.openLink( info , held , this.key ).catch( () => null );
      if ( found ) await this.learn( found );
      return true;
    }
    // A ticket has the number of the check-in after the barcode: "9123456789-12".
    const plain = held.replace( /-[1-9]\d{0,5}$/ , "" );
    this.belong( /^\d+$/.test( plain ) ? plain : held );
    if ( !info ) {
      this.set( "ticket" , "" );
      return true;
    }
    const { edit , told , rest } = await PhoneCode.readTicket( info , plain , this.key );
    this.set( "ticket" , rest );
    await this.answered( edit );
    if ( told ) await this.learn( told );
    return true;
  },

  // This phone is now theirs.
  belong( pass ) {
    const before = this.get( "pass" ) , draft = this.read( "draft" );
    if ( pass === before ) return;
    [ "link" , "code" , "ticket" , "draft" , "known" ].forEach( ( name ) => this.set( name , "" ) );
    // A first visit after signing up here: they go on from what they typed.
    if ( !before && draft && draft.sign_up ) this.knows( draft.sheet , [] );
    this.set( "pass" , pass );
  },

  // A newer ticket names the change that the desk answered last. What they typed
  // is kept for the form. Whether all of it was accepted, a ticket cannot say.
  async answered( edit ) {
    const draft = this.read( "draft" );
    if ( !edit || !draft || draft.edit !== edit ) return;
    const { sheet , on_file } = this.known();
    this.knows( { ...sheet , ...draft.sheet } , on_file );
    await this.propose( {} );
  },

  // The closet's details are newer than what this phone knew. What they leave
  // out stays as the phone has it. Of changes still waiting, those the closet has
  // by now are done, and all of them when the desk answered them.
  async learn( { sheet , on_file , edit } ) {
    const draft = this.read( "draft" ) , before = this.known().sheet;
    const now = { ...Object.fromEntries( on_file.filter( ( path ) => path in before ).map( ( path ) => [ path , before[ path ] ] ) ) , ...sheet };
    this.knows( now , on_file );
    if ( !draft || draft.sign_up ) return;
    if ( edit && draft.edit === edit ) return this.propose( {} );
    const left = PhoneCode.changes( now , draft.sheet );
    if ( Object.keys( left ).length !== Object.keys( draft.sheet ).length ) await this.propose( left , draft.edit );
  },

  // ---- a link's own ---------------------------------------------------------

  // How long to wait for the server.
  WAIT_MS: 8000,

  // Asks the server: { status , reply }. Throws without an answer of its own,
  // as from a hotel's sign-in page.
  async ask( id , body ) {
    const how = body ? { method: "POST" , headers: { "Content-Type": "application/json" } , body: JSON.stringify( body ) } : {};
    const response = await fetch( "/link/" + id , { ...how , cache: "no-store" , signal: AbortSignal.timeout( this.WAIT_MS ) } );
    const reply = await response.json();
    if ( !response.ok && !( response.status === 404 && reply.error ) ) throw new Error( "unavailable" );
    return { status: response.status , reply: reply };
  },

  // Gets what the link holds, and sends what did not get there before. Answers
  // "gone" when it opens nothing, "offline" without an answer, or "".
  async load() {
    const secret = this.get( "link" );
    if ( !secret ) return "";
    const keys = await PhoneCode.linkKeys( secret );
    let card = null , theirs = null;
    try {
      const { status , reply } = await this.ask( keys.id );
      if ( status === 404 ) {
        [ "known" , "draft" ].forEach( ( name ) => this.set( name , "" ) );
        return "gone";
      }
      card = await PhoneCode.openCard( keys , reply.card );
      if ( reply.edit ) theirs = await PhoneCode.openEdit( keys , reply.edit ).catch( () => null );
    } catch ( error ) {
      return "offline";
    }
    this.set( "pass" , card.barcode );
    this.set( "known" , JSON.stringify( { sheet: card.sheet , on_file: card.on_file , all: card.all , hints: card.hints } ) );
    const draft = this.read( "draft" );
    // Changes from another phone, or none any more once the desk answered.
    const closed = theirs ? theirs.closed.map( ( part ) => PhoneCode.toBase64( part ) ) : [];
    const mine = draft && draft.edit !== card.edit && ( draft.unsent || ( theirs && theirs.edit === draft.edit ) );
    if ( !mine ) this.set( "draft" , theirs ? JSON.stringify( { sheet: theirs.sheet , edit: theirs.edit , closed: closed } ) : "" );
    else if ( draft.unsent ) {
      if ( theirs && ![ draft.edit , draft.after ].includes( theirs.edit ) ) this.set( "draft" , JSON.stringify( { ...draft , closed: closed } ) );
      await this.send();
    }
    return "";
  },

  // Sends the draft. Without an answer it stays unsent, for the next load.
  async send() {
    const { sheet , edit , closed = [] } = this.read( "draft" );
    const { all = false , on_file } = this.known();
    const keys = await PhoneCode.linkKeys( this.get( "link" ) );
    // Whoever finds the ticket reads this too. What the closet does not show
    // them, only the desk can open. While it hides one of their names, that is
    // all of them, also one it did not have.
    const nameless = PhoneCode.NAMES.some( ( path ) => on_file.includes( path ) );
    const open = ( path ) => all || ( PhoneCode.MINIMAL.includes( path ) && !( nameless && PhoneCode.NAMES.includes( path ) ) ) || path === PhoneCode.TICKET_NAME;
    const some = ( wanted ) => Object.fromEntries( Object.entries( sheet ).filter( ( [ path ] ) => open( path ) === wanted ) );
    const parts = closed.slice( -8 ).map( ( part ) => PhoneCode.fromBase64( part ) );
    if ( Object.keys( some( false ) ).length ) parts.push( await PhoneCode.closeFields( keys , some( false ) , this.key ) );
    const nothing = !parts.length && !Object.keys( sheet ).length;
    try {
      const { status } = await this.ask( keys.id , { edit: nothing ? "" : await PhoneCode.sealEdit( keys , { sheet: some( true ) , edit: edit , closed: parts } ) } );
      if ( status === 404 ) return;
    } catch ( error ) {
      return;
    }
    this.set( "draft" , nothing ? "" : JSON.stringify( { sheet: sheet , edit: edit , closed: closed } ) );
  },

  // ---- how the QR codes look (look.js) --------------------------------------

  LOOK: "closet-look",

  // As it was the last time, for a phone without a signal.
  look() {
    let kept = null;
    try { kept = JSON.parse( window.localStorage.getItem( this.LOOK ) ); } catch ( error ) { /* the default */ }
    return ClosetLook.read( kept );
  },

  // As the admins have it now, or as it was without an answer.
  async askLook() {
    try {
      const response = await fetch( "/look" , { cache: "no-store" , signal: AbortSignal.timeout( this.WAIT_MS ) } );
      const { look } = await response.json();
      if ( !response.ok || typeof look !== "string" ) return this.look();
      const read = ClosetLook.read( look ? JSON.parse( look ) : null );
      try { window.localStorage.setItem( this.LOOK , JSON.stringify( read ) ); } catch ( error ) { /* for this visit */ }
      return read;
    } catch ( error ) {
      return this.look();
    }
  },

  // ---- what the form makes --------------------------------------------------

  // The code goes on working as theirs after they are registered, because the
  // desk keeps sign_up with the family.
  async signUp( sheet ) {
    const { sign_up = PhoneCode.newId() } = this.read( "draft" ) || {};
    const edit = PhoneCode.newId();
    this.set( "code" , await PhoneCode.seal( { sheet: PhoneCode.filled( sheet ) , edit: edit , sign_up: sign_up } , this.key ) );
    this.set( "draft" , JSON.stringify( { sheet: sheet , edit: edit , sign_up: sign_up } ) );
    await this.keep();
  },

  // sheet: only what changed. edit: names this change, so that the desk asks
  // about it once.
  async propose( sheet , edit = PhoneCode.newId() ) {
    if ( this.get( "link" ) ) {
      const { closed = [] , unsent , after , edit: last } = this.read( "draft" ) || {};
      this.set( "draft" , JSON.stringify( { sheet: sheet , edit: edit , closed: closed , unsent: true , after: unsent ? after : last } ) );
      return this.send();
    }
    const some = Object.keys( sheet ).length > 0;
    this.set( "code" , some ? await PhoneCode.seal( { sheet: sheet , barcode: this.get( "pass" ) , edit: edit } , this.key ) : "" );
    this.set( "draft" , some ? JSON.stringify( { sheet: sheet , edit: edit } ) : "" );
    await this.keep();
  },

  // ---- the page -------------------------------------------------------------

  text( key ) { return I18n.get( "site." + key ); },

  // The service worker keeps these pages on the phone, so the code opens
  // without a signal.
  async start() {
    if ( "serviceWorker" in navigator ) navigator.serviceWorker.register( "/sw.js" ).catch( () => {} );
    await I18n.load();
    I18n.apply();
  },

  notice( key ) {
    Dom.text( Dom.get( "notice" ) , this.text( key ) );
    Dom.show( Dom.get( "notice" ) , true );
  },
};
