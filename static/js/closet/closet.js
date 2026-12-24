// The closet itself: its key and PIN, unlocking, the Sync screen, and setting
// it up. The screens people work on are files of their own, on screens.js.
// What they all stand on is in this folder's other files; see README.md.
//
// state is one of:
//   loading   not worked out yet
//   no_key    this browser has no closet key
//   new_pin   it was just given one (newKey), which needs a PIN
//   locked    it has one, behind its PIN
//   open      unlocked: store is the offline copy, desk works on it, and the
//             key is in memory
//
// Nothing in these screens is tracked (data-no-track), and no undo label
// names a family: both would reach the server in the clear.
const Closet = {
  on: false,
  state: "loading",
  me: null,
  vault: null,
  kept: null,
  store: null,
  desk: null,
  // The desk has read the offline copy, so the screens may ask it things.
  ready: false,
  newKey: "",
  notice: "",
  setup: null,
  // Keys just made, until they are in use (ClosetKeys.make).
  made: null,
  settled: null,
  channel: null,
  idleMs: 30 * 60 * 1000,
  activeKey: "closet-active",
  signOutKey: "closet-sign-out",

  async init( me ) {
    if ( !me.closet_enabled || me.viewing ) return;
    this.on = true;
    this.me = me;
    this.kept = new VaultStore();
    this.vault = new ClosetVault( this.kept );
    Nav.fallback = "check-in";
    Dom.show( Dom.get( "sync-panel" ) , true );
    ClosetScreens.init();
    Dom.show( Dom.get( "closet-setup-panel" ) , App.isAdmin( me ) && this.connected() );
    this.wire();
    await DocsCrypto.load();
    if ( this.connected() ) {
      await this.refreshSetup();
      if ( await this.vault.has() ) {
        Offline.remember( me );
        Offline.register();
      }
    }
    await this.takeLink();
    ClosetLink.onKey = () => this.takeLink();
  },

  // Whether the page has heard from the server since it loaded.
  connected() {
    return Boolean( Api.csrfToken );
  },

  wire() {
    window.addEventListener( "nav" , () => {
      this.paint();
      if ( this.ready ) ClosetScreens.open();
    } );
    Dom.onSubmit( Dom.get( "closet-unlock-form" ) , ( event ) => this.onUnlock( event ) );
    // The fourth digit unlocks by itself; Enter and the button still do.
    Dom.get( "closet-pin" ).addEventListener( "input" , ( event ) => {
      const input = event.target;
      const digits = input.value.replace( /[^0-9]/g , "" ).slice( 0 , 4 );
      if ( digits !== input.value ) input.value = digits;
      if ( digits.length === 4 ) Dom.get( "closet-unlock-form" ).requestSubmit();
    } );
    Dom.onSubmit( Dom.get( "closet-pin-form" ) , ( event ) => this.onNewPin( event ) );
    Dom.onSubmit( Dom.get( "closet-paste-form" ) , ( event ) => this.onPaste( event ) );
    Dom.onSubmit( Dom.get( "closet-made" ) , ( event ) => this.onMade( event ) );
    Dom.onPress( Dom.get( "closet-create" ) , () => this.onMake() );
    Dom.onPress( Dom.get( "closet-replace" ) , () => this.onReplace() );
    Dom.onPress( Dom.get( "closet-made-copy" ) , () => Dom.copy( Dom.get( "closet-made-key" ) ) );
    Dom.onPress( Dom.get( "closet-made-file" ) , () => Dom.download( "closet-key.txt" , this.made.token + "\n" ) );
    Dom.onPress( Dom.get( "closet-made-cancel" ) , () => this.onCancelMade() );
    Dom.onPress( Dom.get( "sync-new-key" ) , () => this.takeNewKey( "" ) );
    Dom.get( "closet-repin" ).addEventListener( "click" , () => this.become( "new_pin" ) );
    Dom.get( "closet-lock" ).addEventListener( "click" , () => this.onCross() );
    Dom.onPress( Dom.get( "sync-now" ) , () => this.store.sync.sync() );
    Dom.onPress( Dom.get( "closet-new-pin" ) , () => this.onChangePin() );
    Dom.onPress( Dom.get( "closet-remove" ) , () => this.onRemove() );

    if ( typeof BroadcastChannel !== "undefined" ) {
      this.channel = new BroadcastChannel( "closet" );
      this.channel.onmessage = ( event ) => {
        if ( event.data === "lock" ) this.lock( false );
        if ( event.data === "gone" ) window.location.reload();
      };
    }
    // Idle in every tab: each one notes use, and each one looks.
    [ "pointerdown" , "keydown" , "wheel" , "touchstart" ].forEach( ( name ) => {
      document.addEventListener( name , () => this.used() , { capture: true , passive: true } );
    } );
    window.setInterval( () => this.lockIfIdle() , 15 * 1000 );
    document.addEventListener( "visibilitychange" , () => this.lockIfIdle() );
    window.setInterval( () => this.paintStatus() , 30 * 1000 );
    window.setInterval( () => this.sendSheet() , 5 * 60 * 1000 );
    // A family changed their info on the website (server/website).
    Changes.watch( "closet_links" , { refresh: () => this.shareLinks() } );
    window.setInterval( () => this.shareLinks() , 5 * 60 * 1000 );
  },

  // Fetches what families changed on the website, and gives it what the records
  // say now: a moment after the last change.
  shareLinksSoon() {
    window.clearTimeout( this.linkTimer );
    this.linkTimer = window.setTimeout( () => this.shareLinks() , 2000 );
  },

  // Offline, or failed: the next change or the timer tries again.
  async shareLinks() {
    const desk = this.desk;
    if ( !this.store || !this.ready || !desk ) return;
    await desk.shareLinks( this.me.role !== "viewer" , App.isAdmin( this.me ) ).catch( () => {} );
    if ( this.desk === desk && this.ready ) ClosetScreens.refresh();
  },

  // Sends the days that changed to the Google Sheet, if there is one: a
  // minute after the last change, so a busy desk sends once in a while.
  sendSheetSoon( delayMs = 60 * 1000 ) {
    if ( this.sheetTimer || !this.desk || !this.desk.googleSheet ) return;
    this.sheetTimer = window.setTimeout( () => {
      this.sheetTimer = null;
      this.sendSheet();
    } , delayMs );
  },

  // How it went shows on the Export page, not as an error.
  async sendSheet() {
    const desk = this.desk;
    if ( !this.store || !desk || !desk.googleSheet ) return;
    await desk.sendDays().catch( () => {} );
    if ( this.desk === desk ) ClosetExportPage.paintSheet();
  },

  say( message ) {
    if ( this.channel ) this.channel.postMessage( message );
  },

  // ---- the key and the PIN --------------------------------------------------

  copyName() { return "copy"; },
  laptopName() { return "laptop"; },

  // A key that came in a link, or none.
  async takeLink() {
    const brought = ClosetLink.key;
    ClosetLink.key = "";
    let key = brought ? ClosetStore.keyIn( brought ) : "";
    if ( brought && !key ) this.notice = "closet.bad_link_key";
    if ( key && await this.outOfUse( key ) ) {
      this.notice = "errors.closet_old_key";
      key = "";
    }
    if ( this.state === "open" ) {
      if ( !key || !this.replacedHere() ) return;
      await this.lock( true );
    }
    this.newKey = key;
    const has = await this.vault.has();
    // The key this browser already has: the link only offers a new PIN.
    const same = key && has && ( await this.kept.get( this.copyName() ) ) === ClosetStore.nameOf( DocsCrypto.parseToken( key ) );
    this.become( key && !same ? "new_pin" : has ? "locked" : "no_key" );
  },

  // Whether the server says the closet has another key now. Without an answer
  // the key is taken as it is: syncing finds out later.
  async outOfUse( key ) {
    const now = await Api.closetStatus().catch( () => null );
    return Boolean( now && now.ready ) && now.key_id !== ClosetKeys.idOf( key );
  },

  become( state ) {
    this.state = state;
    this.paint();
  },

  // Argon2id holds the page up for a moment; the busy button is drawn first.
  drawn() {
    return new Promise( ( resolve ) => window.setTimeout( resolve , 60 ) );
  },

  async onUnlock( event ) {
    event.preventDefault();
    const input = Dom.get( "closet-pin" );
    const pin = input.value;
    if ( this.unlocking || !ClosetVault.validPin( pin ) ) return;
    this.unlocking = true;
    input.value = "";
    try {
      await this.unlock( input , pin );
    } finally {
      this.unlocking = false;
    }
  },

  // A wrong PIN is said in a toast, so the card keeps its size.
  async unlock( input , pin ) {
    await this.drawn();
    let token;
    try {
      token = await this.vault.open( pin );
    } catch ( error ) {
      if ( error.code === "pin_erased" ) {
        this.say( "lock" );
        await this.erased();
        return;
      }
      Dom.toast( error.code === "pin_wrong" ? I18n.get( "closet.pin_wrong" ).replace( "{left}" , error.left ) : Dom.worded( error ) , "error" );
      input.focus();
      return;
    }
    await this.openWith( token );
  },

  async erased() {
    this.notice = "closet.pin_erased";
    this.become( "no_key" );
  },

  async onNewPin( event ) {
    event.preventDefault();
    const first = Dom.get( "closet-new-pin-one" );
    const second = Dom.get( "closet-new-pin-two" );
    const pin = first.value;
    const matches = pin === second.value;
    [ first , second ].forEach( ( input ) => { input.value = ""; } );
    if ( !ClosetVault.validPin( pin ) || !matches ) {
      this.problem( I18n.get( matches ? "errors.pin_format" : "closet.pin_mismatch" ) );
      first.focus();
      return;
    }
    const token = this.newKey;
    const name = ClosetStore.nameOf( DocsCrypto.parseToken( token ) );
    const before = await this.kept.get( this.copyName() );
    if ( before && before !== name ) {
      // Sealed with another key, which this one cannot open.
      const waiting = await ClosetStore.waitingIn( before );
      if ( waiting && !( await Dom.confirm( I18n.get( "closet.other_copy_confirm" ).replace( "{count}" , waiting ) ) ) ) return;
      await ClosetStore.wipeCopy( before );
    }
    await this.drawn();
    await this.vault.save( token , pin );
    await this.kept.update( this.copyName() , () => name );
    if ( this.connected() ) Offline.remember( this.me );
    Offline.register();
    this.askToStay();
    await this.openWith( token );
  },

  async onPaste( event ) {
    event.preventDefault();
    const input = Dom.get( "closet-paste" );
    const text = input.value.trim();
    input.value = "";
    // A whole link works as well as the key alone.
    const at = text.indexOf( ClosetLink.prefix );
    const key = ClosetStore.keyIn( at < 0 ? text : text.slice( at + ClosetLink.prefix.length ) );
    if ( !key ) {
      this.problem( I18n.get( "errors.closet_bad_key" ) );
      return;
    }
    if ( await this.outOfUse( key ) ) {
      this.problem( I18n.get( "errors.closet_old_key" ) );
      return;
    }
    this.newKey = key;
    this.become( "new_pin" );
  },

  async onChangePin() {
    this.newKey = ClosetLink.share;
    await this.lock( false );
    this.become( "new_pin" );
  },

  async openWith( token ) {
    const api = new ClosetApi( {
      key: ClosetKeys.idOf( token ),
      before: () => this.reconnect(),
      onSignedOut: () => Api.sessionEnded(),
    } );
    const store = new ClosetStore( token , api );
    store.sync.on( "change" , () => this.refreshSoon() );
    store.sync.on( "status" , ( status ) => {
      const before = this.replacedHere();
      // The stream dropped while all was quiet: try the server now, so an
      // unreachable one shows as offline instead of synced.
      if ( this.settled && this.settled.live && !status.live && status.state === "idle" ) store.sync.sync();
      this.settled = this.steady( status );
      if ( this.replacedHere() && !before ) App.showError( I18n.get( "errors.closet_key_replaced" ) );
      this.paintStatus();
      this.refreshSync();
    } );
    this.used( true );
    this.store = store;
    this.desk = new ClosetDesk( { store: store , who: this.me.display_name } );
    this.newKey = "";
    this.notice = "";
    ClosetLink.share = token;
    await store.start();
    this.become( "open" );
    this.registerLaptop();
    await this.refresh();
  },

  // Every tab forgets the key and what it opened.
  async lock( everywhere ) {
    if ( everywhere ) this.say( "lock" );
    const store = this.store;
    if ( !store ) return;
    this.ready = false;
    ClosetScreens.clear();
    this.store = null;
    this.desk = null;
    this.settled = null;
    ClosetLink.share = "";
    Undo.clear();
    // Nothing that was decrypted stays in the page, typed or drawn.
    [ "form-modal" , "confirm-modal" ].forEach( ( id ) => {
      const modal = bootstrap.Modal.getInstance( Dom.get( id ) );
      if ( modal ) modal.hide();
    } );
    Dom.clear( Dom.get( "form-modal-fields" ) );
    [ "sync-waiting" , "sync-conflicts" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
    this.become( "locked" );
    await store.close();
  },

  // Locking with nothing to follow, as takeNewKey has: the time to load the
  // screens that a start without the server left out.
  async lockUp() {
    await this.lock( true );
    if ( Fresh.partial && Fresh.safe() ) window.location.reload();
  },

  used( now ) {
    if ( !this.store && !now ) return;
    // Back after a night with the lid closed: locked, not refreshed.
    if ( !now && this.lockIfIdle() ) return;
    if ( !now && Date.now() - this.lastUsed < 10 * 1000 ) return;
    this.lastUsed = Date.now();
    try { window.localStorage.setItem( this.activeKey , String( this.lastUsed ) ); } catch ( error ) { /* this tab still knows */ }
  },

  lockIfIdle() {
    if ( !this.store ) return false;
    let last = this.lastUsed;
    try { last = Math.max( last , Number( window.localStorage.getItem( this.activeKey ) ) || 0 ); } catch ( error ) { /* this tab's own */ }
    if ( Date.now() - last < this.idleMs ) return false;
    this.lockUp();
    return true;
  },

  // ---- the server -----------------------------------------------------------

  // Ahead of each request: after a start without the server, the page first
  // has to hear who is signed in now.
  async reconnect() {
    if ( this.connected() ) return;
    let me;
    try {
      me = await Api.me();
    } catch ( error ) {
      // No answer, or a proxy's own page for a server that is away: offline,
      // which is no sync problem.
      throw Object.assign( error , { status: Offline.away( error ) ? 0 : error.status } );
    }
    if ( !me.authenticated ) {
      Api.sessionEnded();
      throw new Error( "signed out" );
    }
    if ( me.id !== this.me.id ) {
      window.location.reload();
      throw new Error( "another account" );
    }
    this.me = me;
    Offline.remember( me );
    App.cameBack( me );
    this.registerLaptop();
  },

  // So that this browser can be told to delete its copy once the account is
  // disabled, which ends the session that would otherwise say so.
  async registerLaptop() {
    if ( !this.connected() ) return;
    try {
      const had = await this.kept.get( this.laptopName() );
      if ( had && had.user_id === this.me.id ) return;
      const made = await Api.addClosetLaptop();
      await this.kept.update( this.laptopName() , () => ( { user_id: this.me.id , laptop: made.laptop } ) );
    } catch ( error ) { /* the next unlock tries again */ }
  },

  // On the signed-out page. Answers whether this browser's copy was deleted.
  async signedOut() {
    const me = Offline.remembered();
    if ( !me ) return false;
    try {
      const had = await new VaultStore().get( "laptop" );
      if ( !had || !( await Api.checkClosetLaptop( had.laptop ) ).clear ) return false;
      await this.wipe();
      return true;
    } catch ( error ) {
      return false;
    }
  },

  // The key, the offline copy and who was here, whatever state it is in.
  async wipe() {
    const kept = new VaultStore();
    const name = await kept.get( "copy" );
    await new ClosetVault( kept ).erase();
    if ( this.store ) {
      const store = this.store;
      this.store = null;
      this.desk = null;
      ClosetLink.share = "";
      await store.wipe();
    }
    if ( name ) await ClosetStore.wipeCopy( name );
    for ( const each of [ "copy" , "laptop" ] ) await kept.update( each , () => null );
    Offline.forget();
    this.say( "gone" );
  },

  async waiting() {
    const name = await this.kept.get( this.copyName() );
    return name ? ClosetStore.waitingIn( name ) : 0;
  },

  async confirmWipe( key ) {
    const waiting = await this.waiting();
    return Dom.confirm( waiting ? I18n.get( "closet.unsent_confirm" ).replace( "{count}" , waiting ) : key ? I18n.get( key ) : "" );
  },

  // Before signing out. False when they would rather not.
  async leave() {
    if ( !this.on ) return true;
    if ( !( await this.confirmWipe( "" ) ) ) return false;
    await this.wipe();
    return true;
  },

  async onRemove() {
    if ( !( await this.confirmWipe( "closet.remove_confirm" ) ) ) return;
    await this.wipe();
    window.location.reload();
  },

  // ---- setting it up (admin) ------------------------------------------------

  async refreshSetup() {
    try {
      this.setup = await Api.closetStatus();
    } catch ( error ) {
      return;
    }
    this.paintSetup();
  },

  paintSetup() {
    const { ready , key_since } = this.setup;
    const state = I18n.get( ready ? "closet.setup_ready" : "closet.setup_none" );
    Dom.text( Dom.get( "closet-setup-state" ) , state.replace( "{date}" , ready ? new Date( key_since ).toLocaleDateString() : "" ) );
    const made = Boolean( this.made );
    Dom.show( Dom.get( "closet-setup-create" ) , !ready && !made );
    Dom.show( Dom.get( "closet-setup-replace" ) , ready && !made );
    Dom.show( Dom.get( "closet-made" ) , made );
    Dom.text( Dom.get( "closet-made-key" ) , made ? this.made.token : "" );
    Dom.text( Dom.get( "closet-made-finish" ) , I18n.get( ready ? "closet.replace_finish" : "closet.create_finish" ) );
    Dom.get( "closet-made-saved" ).checked = false;
    Dom.show( Dom.get( "closet-made-progress" ) , false );
  },

  // A key nobody has saved yet, so nothing is sealed with it and cancelling
  // loses nothing.
  onMake() {
    this.made = ClosetKeys.make();
    this.paintSetup();
  },

  async onReplace() {
    if ( this.state !== "open" || !this.connected() ) {
      App.showError( I18n.get( this.connected() ? "errors.closet_locked_here" : "errors.closet_needs_server" ) );
      return;
    }
    if ( !( await Dom.confirm( I18n.get( "closet.replace_confirm" ) ) ) ) return;
    this.onMake();
  },

  onCancelMade() {
    this.made = null;
    this.paintSetup();
  },

  async onMade( event ) {
    event.preventDefault();
    const { made , store } = this;
    const replacing = this.setup.ready;
    if ( replacing && !store ) {
      App.showError( I18n.get( "errors.closet_locked_here" ) );
      return;
    }
    const cancel = Dom.get( "closet-made-cancel" );
    const line = Dom.get( "closet-made-progress" );
    cancel.disabled = true;
    try {
      if ( replacing ) {
        Dom.show( line , true );
        await ClosetKeys.replace( { store: store , admin: Api , made: made , progress: ( done , total ) => {
          // Sealing again is use, so the closet does not lock half way.
          this.used();
          Dom.text( line , I18n.get( "closet.replace_progress" ).replace( "{done}" , done ).replace( "{total}" , total ) );
        } } );
      } else {
        await Api.createCloset( made.locks );
      }
    } catch ( error ) {
      // The answer may have been lost after the server did it.
      const now = await Api.closetStatus().catch( () => ( {} ) );
      if ( now.key_id !== made.id ) {
        Dom.show( line , false );
        App.showError( Dom.worded( error ) );
        return;
      }
    } finally {
      cancel.disabled = false;
    }
    this.made = null;
    await this.refreshSetup();
    Dom.toast( I18n.get( replacing ? "closet.replaced" : "closet.created_closet" ) , "ok" );
    await this.takeNewKey( made.token );
    Nav.show( "check-in" );
  },

  // From the key this browser had, if any, to another, which needs a PIN. ""
  // asks for the key first.
  async takeNewKey( token ) {
    Dom.show( Dom.get( "error-banner" ) , false );
    await this.lock( true );
    this.newKey = token;
    this.become( token ? "new_pin" : "no_key" );
  },

  // Whether the server said that the key here is no longer the one in use.
  replacedHere() {
    return Boolean( this.settled ) && this.settled.error === "closet_key_replaced";
  },

  // The cross in the top bar locks an open closet. While it is locked, it goes
  // to where the PIN is asked for.
  onCross() {
    if ( this.state === "open" ) return this.lockUp();
    if ( Dom.get( "closet-gate" ).hidden ) Nav.show( "check-in" );
    this.paint();
  },

  // ---- drawing --------------------------------------------------------------

  problem( text ) {
    Dom.text( Dom.get( "closet-problem" ) , text );
    Dom.show( Dom.get( "closet-problem" ) , text !== "" );
  },

  paint() {
    if ( !this.on ) return;
    const open = this.state === "open";
    document.documentElement.toggleAttribute( "data-closet-open" , open );
    Dom.show( Dom.get( "closet-gate" ) , !open && this.state !== "loading" && ( Nav.current() === "sync" || ClosetScreens.has( Nav.current() ) ) );
    Dom.show( Dom.get( "closet-bar" ) , true );
    const cross = Dom.get( "closet-lock" );
    const press = I18n.get( open ? "closet.cross_open" : "closet.cross_locked" );
    cross.classList.toggle( "closet-lock-open" , open );
    cross.setAttribute( "aria-label" , press );
    cross.title = press;
    Dom.show( cross , this.state !== "loading" );
    const missing = this.state === "no_key" && this.setup && !this.setup.ready;
    Dom.show( Dom.get( "closet-unlock-form" ) , this.state === "locked" );
    Dom.show( Dom.get( "closet-repin" ) , this.newKey !== "" );
    Dom.show( Dom.get( "closet-pin-form" ) , this.state === "new_pin" );
    Dom.show( Dom.get( "closet-no-key" ) , this.state === "no_key" && !missing );
    Dom.show( Dom.get( "closet-not-ready" ) , Boolean( missing ) );
    Dom.show( Dom.get( "closet-setup-link" ) , App.isAdmin( this.me ) );
    Dom.text( Dom.get( "closet-gate-heading" ) , I18n.get( "closet.heading_" + ( missing ? "not_ready" : this.state ) ) );
    // Locked, the card is the PIN field and Unlock alone.
    Dom.show( Dom.get( "closet-gate-heading" ) , this.state !== "locked" || Boolean( missing ) );
    this.problem( this.notice ? I18n.get( this.notice ) : "" );
    if ( !open ) {
      const input = { locked: "closet-pin" , new_pin: "closet-new-pin-one" }[ this.state ];
      if ( input && !Dom.get( "closet-gate" ).hidden ) Dom.get( input ).focus();
    }
    this.paintStatus();
  },

  // status, but a sync that failed stands as failed until one succeeds: each
  // new try passes through "syncing", and through "idle" when another tab has
  // the turn, which would make the top bar flash.
  steady( status ) {
    const before = this.settled && this.settled.state;
    const trying = [ "syncing" , "elsewhere" , "idle" ].includes( status.state ) && status.error;
    return trying && [ "offline" , "error" ].includes( before ) ? { ...status , state: before } : status;
  },

  // How long the closet may go without a sync before the top bar says so.
  quietMs: 24 * 60 * 60 * 1000,
  overdue( last ) {
    return !last || Date.now() - new Date( last ) > this.quietMs;
  },

  // One word for how things stand, for the top bar and the Sync screen.
  standing() {
    if ( this.state !== "open" || !this.settled ) return this.state === "open" ? "syncing" : "locked";
    const { state , refused } = this.settled;
    if ( state === "offline" || !navigator.onLine ) return "offline";
    if ( state === "error" || refused ) return "problem";
    if ( state === "syncing" && this.settled.pending ) return "syncing";
    return "synced";
  },

  icons: {
    locked: "bi-dash-circle", syncing: "bi-arrow-repeat", synced: "bi-cloud-check",
    offline: "bi-cloud-slash", problem: "bi-exclamation-triangle",
  },

  paintStatus() {
    if ( !this.on ) return;
    const standing = this.standing();
    const word = I18n.get( "closet.standing_" + standing );
    Dom.get( "closet-standing-icon" ).className = "bi " + this.icons[ standing ];
    Dom.text( Dom.get( "closet-standing" ) , word );
    const waiting = this.settled ? this.settled.pending : 0;
    Dom.show( Dom.get( "closet-waiting" ) , waiting > 0 );
    Dom.text( Dom.get( "closet-waiting" ) , I18n.get( "closet.waiting" ).replace( "{count}" , waiting ) );
    const last = this.settled && this.settled.last_sync;
    const when = I18n.get( last ? "closet.last_sync" : "closet.never_synced" ).replace( "{when}" , last ? Dom.ago( new Date( last ) ) : "" );
    Dom.text( Dom.get( "closet-last" ) , this.state === "open" ? when : "" );
    Dom.text( Dom.get( "sync-state" ) , word );
    Dom.text( Dom.get( "sync-last" ) , when );
    const reason = standing === "problem" && this.settled.error ? this.reason( this.settled.error ) : "";
    Dom.text( Dom.get( "sync-reason" ) , reason );
    Dom.show( Dom.get( "sync-reason" ) , reason !== "" );
    Dom.show( Dom.get( "sync-new-key" ) , this.replacedHere() );
    // The Sync link and the bar's status are there only when something needs
    // a look: no server for a day, a problem, changes not sent yet, conflicts to read,
    // or records that did not open. Its screen stays at /sync either way.
    const away = standing === "offline" && Boolean( this.settled ) && this.overdue( this.settled.last_sync );
    const attention = this.state === "open" && ( away || standing === "problem" || waiting > 0
      || this.noteCount > 0 || ( this.desk && this.desk.broken > 0 ) || this.replacedHere() );
    Dom.show( Dom.get( "closet-bar-link" ) , attention );
    Dom.show( document.querySelector( '#sidebar-nav [data-nav="sync"]' ) , attention || Nav.current() === "sync" );
  },

  reason( code ) {
    return I18n.get( "errors." + code ) || I18n.get( "closet.refused" ).replace( "{reason}" , () => code );
  },

  // Changes come in bursts while a laptop catches up.
  refreshSoon() {
    if ( this.refreshTimer ) return;
    this.refreshTimer = window.setTimeout( () => {
      this.refreshTimer = null;
      this.refresh();
    } , 100 );
  },

  async refresh() {
    const store = this.store;
    if ( !store ) return;
    try {
      await this.desk.refresh();
      if ( this.store !== store ) return;
      const look = ClosetLook.of( this.desk.index.values );
      Qr.keep( look );
      await ClosetPass.use( look );
      if ( this.store !== store ) return;
    } catch ( error ) {
      if ( this.store === store ) App.showError( Dom.worded( error ) );
      return;
    }
    if ( this.ready ) {
      ClosetScreens.refresh();
      this.sendSheetSoon();
    } else {
      this.ready = true;
      ClosetScreens.open();
      this.sendSheetSoon( 5 * 1000 );
    }
    this.shareLinksSoon();
    Dom.show( Dom.get( "sync-broken" ) , this.desk.broken > 0 );
    Dom.text( Dom.get( "sync-broken" ) , I18n.get( "closet.broken" ).replace( "{count}" , this.desk.broken ) );
    await this.refreshSync();
  },

  // ---- the Sync screen ------------------------------------------------------

  title( collection , id ) {
    const { index } = this.desk;
    const family = collection === "clients" ? index.family( id ) : null;
    const visit = collection === "visits" ? index.visit( id ) : null;
    const text = family ? family.name : visit ? visit.data.name + ", " + ClosetDays.label( visit.data.day ) : I18n.get( "closet.unnamed" );
    return I18n.get( "closet.kind_" + collection ).replace( "{name}" , () => text );
  },

  async refreshSync() {
    const store = this.store;
    if ( !store ) return;
    let waiting , notes;
    try {
      waiting = await store.sync.pending();
      notes = await store.notes.list();
    } catch ( error ) {
      return;
    }
    if ( this.store !== store ) return;
    Dom.show( Dom.get( "sync-waiting-empty" ) , !waiting.length );
    Dom.swap( Dom.get( "sync-waiting" ) , ...waiting.slice( 0 , 100 ).map( ( entry ) => this.waitingRow( entry ) ) );
    Dom.show( Dom.get( "sync-conflicts-empty" ) , !notes.length );
    Dom.swap( Dom.get( "sync-conflicts" ) , ...notes.reverse().map( ( note ) => this.noteRow( note ) ) );
    this.noteCount = notes.length;
    this.paintStatus();
    this.paintStay();
  },

  waitingRow( entry ) {
    const lines = [ Dom.el( "div" , { text: this.title( entry.collection , entry.id ) + " · " + I18n.get( entry.op === "delete" ? "closet.op_delete" : "closet.op_set" ) } ) ];
    if ( entry.error ) lines.push( Dom.el( "div" , { class: "small text-danger" , text: this.reason( entry.error ) } ) );
    const children = [ Dom.el( "div" , { class: "closet-family" , children: lines } ) ];
    if ( entry.error ) {
      children.push( Dom.el( "button" , { class: "btn btn-sm btn-outline-danger ms-auto" , text: I18n.get( "closet.discard" ) , attrs: { type: "button" } , on: { click: async () => {
        if ( await Dom.confirm( I18n.get( "closet.discard_confirm" ) ) ) await this.store.sync.discard( entry.collection , entry.id );
      } } } ) );
    }
    return Dom.el( "li" , { class: "list-group-item d-flex flex-wrap align-items-center gap-2" , children: children } );
  },

  // A family member or shopper: a name when there is one, else what is known.
  personText( person ) {
    return [ person.first_name , person.last_name ].filter( Boolean ).join( " " ) || [ person.sex , person.age >= 0 ? person.age : "" ].filter( ( part ) => part !== "" ).join( " " ) || "?";
  },

  noteRow( note ) {
    const show = ( value ) => {
      if ( value === null || value === undefined || value === "" ) return I18n.get( "closet.nothing" );
      if ( Array.isArray( value ) ) return value.map( ( each ) => ( typeof each === "object" ? this.personText( each ) : each ) ).join( ", " ) || I18n.get( "closet.nothing" );
      if ( typeof value === "object" ) return value.identity ? [ ClosetRules.name( value ) , value.phone_number , ( value.barcodes || [] ).join( ", " ) ].filter( Boolean ).join( " · " ) : JSON.stringify( value );
      return String( value );
    };
    const lines = note.fields.map( ( field ) => Dom.el( "div" , { class: "small text-break" , text: note.deleted
      ? I18n.get( "closet.conflict_deleted" ).replace( "{dropped}" , () => show( field.dropped ) )
      : I18n.get( "closet.conflict_field" ).replace( "{field}" , () => I18n.get( "closet.field_" + field.path.replaceAll( "." , "_" ) ) || field.path ).replace( "{kept}" , () => show( field.kept ) ).replace( "{dropped}" , () => show( field.dropped ) ) } ) );
    return Dom.el( "li" , { class: "list-group-item d-flex flex-wrap align-items-center gap-2" , children: [
      Dom.el( "div" , { class: "closet-family" , children: [
        Dom.el( "div" , { children: [ Dom.el( "span" , { text: this.title( note.collection , note.id ) + " · " } ) , Dom.when( new Date( note.at ).toISOString() ) ] } ),
      ].concat( lines ) } ),
      Dom.el( "button" , { class: "btn btn-sm btn-outline-secondary ms-auto" , text: I18n.get( "closet.dismiss" ) , attrs: { type: "button" } , on: { click: async () => {
        await this.store.notes.remove( note.key );
        await this.refreshSync();
      } } } ),
    ] } );
  },

  // Without this a browser short of space may delete the offline copy, unsent
  // changes included.
  async askToStay() {
    if ( !navigator.storage || !navigator.storage.persist ) return;
    await navigator.storage.persist();
    this.paintStay();
  },

  async paintStay() {
    const stays = Boolean( navigator.storage && navigator.storage.persisted ) && await navigator.storage.persisted();
    Dom.text( Dom.get( "sync-storage" ) , I18n.get( stays ? "closet.storage_safe" : "closet.storage_at_risk" ) );
    Dom.get( "sync-storage" ).className = stays ? "text-body-secondary" : "alert alert-warning";
  },
};
