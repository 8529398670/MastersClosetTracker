// What this phone keeps of a family. None of it can be read by the website's
// server: it gets the barcode and the encrypted code back for a cookie
// (site/keep.go), and nothing else.
const Phone = {
  KEYS: {
    // Their barcode number. Phones that saved a pass on the old website have
    // it under this name.
    pass: "mct-pass",
    // The encrypted code for the desk: a sign-up, or changes.
    code: "mct-code",
    // What that code says, to go on editing it: { sheet , edit , sign_up }.
    draft: "mct-draft",
    // Their details as the closet last gave them: a sheet (PhoneCode), with only
    // the fields it gave.
    known: "mct-known",
    // Whether it last showed the QR code or the barcode.
    shown: "mct-pass-mode",
  },
  // A sign-up code of the old website.
  OLD_CODE: "mct-presignup",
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
    if ( !found && ( name === "pass" || name === "code" ) ) found = this.cookie( key ) || ( name === "code" && this.old() );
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
      if ( name === "code" ) window.localStorage.removeItem( this.OLD_CODE );
    } catch ( error ) { /* for this visit */ }
  },

  read( name ) {
    try { return JSON.parse( this.get( name ) ); } catch ( error ) { return null; }
  },

  cookie( key ) {
    const [ , value ] = new RegExp( "(?:^|; )" + key + "=([A-Za-z0-9-]+)" ).exec( document.cookie ) || [];
    return value || "";
  },

  old() {
    try { return window.localStorage.getItem( this.OLD_CODE ) || ""; } catch ( error ) { return ""; }
  },

  // Asks the server to set the cookies again, for another 400 days.
  async keep() {
    const pass = this.get( "pass" ) , code = this.get( "code" );
    if ( !pass && !code ) return;
    try {
      await fetch( "/keep" , { method: "POST" , headers: { "Content-Type": "application/json" } , body: JSON.stringify( { pass: pass , code: code } ) , keepalive: true } );
    } catch ( error ) { /* offline: next time */ }
  },

  forget() {
    Object.keys( this.KEYS ).forEach( ( name ) => this.set( name , "" ) );
  },

  // ---- a link from a ticket or the desk: /#<barcode>.<info> -----------------

  // Takes it out of the address. Answers whether it could be read; null
  // without one.
  async take() {
    let text = window.location.hash.slice( 1 );
    if ( !text ) return null;
    window.history.replaceState( null , "" , "/" );
    try { text = decodeURIComponent( text ); } catch ( error ) { return false; }
    const [ , held , info ] = /^([A-Za-z0-9-]{1,32})(?:\.([A-Za-z2-7]+))?$/.exec( text.trim() ) || [];
    if ( !held ) return false;
    const { pass , found } = await this.unlock( held , info );
    if ( pass !== this.get( "pass" ) ) {
      // A first visit after signing up, or someone else's phone now.
      [ "code" , "draft" , "known" ].forEach( ( name ) => this.set( name , "" ) );
      this.set( "pass" , pass );
    }
    if ( found ) await this.learn( found );
    return true;
  },

  // A ticket has the number of the check-in after the barcode: "9123456789-12".
  // The info is sealed for the barcode, so it also says which part that is.
  async unlock( held , info ) {
    const plain = held.replace( /-[1-9]\d{0,5}$/ , "" );
    if ( info && this.key ) {
      for ( const pass of new Set( [ plain , held ] ) ) {
        try { return { pass: pass , found: await PhoneCode.openLink( info , pass , this.key ) }; } catch ( error ) { /* the other, or sealed for a key from before */ }
      }
    }
    return { pass: /^\d+$/.test( plain ) ? plain : held };
  },

  // The closet's details are newer than what this phone knew. Of changes still
  // waiting, those the closet has by now are done, and all of them when the desk
  // answered them.
  async learn( { sheet , edit } ) {
    const draft = this.read( "draft" );
    const known = { ...this.read( "known" ) , ...sheet };
    const answered = draft && !draft.sign_up && draft.edit === edit;
    // Accepted or not: this phone was not told.
    if ( answered ) Object.keys( draft.sheet ).forEach( ( path ) => { if ( !( path in sheet ) ) delete known[ path ]; } );
    this.set( "known" , JSON.stringify( known ) );
    if ( answered ) return this.propose( {} );
    if ( !draft || draft.sign_up ) return;
    const left = PhoneCode.changes( sheet , draft.sheet );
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
