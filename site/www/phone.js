// What this phone keeps of a family. None of it can be read by the website's
// server: it gets the barcode and the two encrypted codes back for cookies
// (site/keep.go), and nothing else.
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
    // What the code for the desk says, to go on editing it: { sheet , edit , sign_up }.
    draft: "mct-draft",
    // Their details as far as this phone knows them, from their ticket, "Send to
    // phone" or what was typed here: { sheet , on_file }. The sheet (PhoneCode)
    // has only the fields it knows, empty where the closet has nothing. on_file:
    // the others that the closet has.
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
    const [ , held , mark , info ] = /^([A-Za-z0-9-]{1,32})(?:([./])([A-Za-z2-7]+))?$/.exec( text.trim() ) || [];
    if ( !held ) return false;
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
    [ "code" , "ticket" , "draft" , "known" ].forEach( ( name ) => this.set( name , "" ) );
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
