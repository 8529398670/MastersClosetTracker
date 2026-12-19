// The closet's screens: unlocking, the families list, syncing, and setting it
// up. What they stand on is in this folder's other files; see README.md.
//
// state is one of:
//   loading   not worked out yet
//   no_key    this browser has no closet key
//   new_pin   it was just given one (newKey), which needs a PIN
//   locked    it has one, behind its PIN
//   open      unlocked: store is the offline copy, and the key is in memory
//
// The list here is a stand-in until the real check-in screens are moved over.
// Nothing in these screens is tracked (data-no-track), and no undo label
// names a family: both would reach the server in the clear.
const Closet = {
  on: false,
  state: "loading",
  me: null,
  vault: null,
  kept: null,
  store: null,
  newKey: "",
  notice: "",
  setup: null,
  families: [],
  visits: [],
  settled: null,
  channel: null,
  idleMs: 30 * 60 * 1000,
  activeKey: "closet-active",
  signOutKey: "closet-sign-out",
  screens: [ "families" , "sync" ],

  async init( me ) {
    if ( !me.closet_enabled || me.scope === "c" || me.viewing ) return;
    this.on = true;
    this.me = me;
    this.kept = new VaultStore();
    this.vault = new ClosetVault( me.scope , this.kept );
    Nav.fallback = "families";
    [ "families-panel" , "sync-panel" ].forEach( ( id ) => Dom.show( Dom.get( id ) , true ) );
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
    window.addEventListener( "nav" , () => this.paint() );
    Dom.onSubmit( Dom.get( "closet-unlock-form" ) , ( event ) => this.onUnlock( event ) );
    Dom.onSubmit( Dom.get( "closet-pin-form" ) , ( event ) => this.onNewPin( event ) );
    Dom.onSubmit( Dom.get( "closet-paste-form" ) , ( event ) => this.onPaste( event ) );
    Dom.onSubmit( Dom.get( "closet-setup-form" ) , ( event ) => this.onSetup( event ) );
    Dom.get( "closet-repin" ).addEventListener( "click" , () => this.become( "new_pin" ) );
    Dom.get( "closet-lock" ).addEventListener( "click" , () => this.lock( true ) );
    Dom.get( "families-add" ).addEventListener( "click" , () => this.onEditFamily( null ) );
    Dom.get( "families-search" ).addEventListener( "input" , () => this.paintFamilies() );
    Dom.onPress( Dom.get( "sync-now" ) , () => this.store.sync.sync() );
    Dom.onPress( Dom.get( "closet-new-pin" ) , () => this.onChangePin() );
    Dom.onPress( Dom.get( "closet-remove" ) , () => this.onRemove() );

    if ( typeof BroadcastChannel !== "undefined" ) {
      this.channel = new BroadcastChannel( "closet-" + this.me.scope );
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
  },

  say( message ) {
    if ( this.channel ) this.channel.postMessage( message );
  },

  // ---- the key and the PIN --------------------------------------------------

  copyName() { return "copy:" + this.me.scope; },
  laptopName() { return "laptop:" + this.me.scope; },

  // A key that came in a link, or none.
  async takeLink() {
    const brought = ClosetLink.key;
    ClosetLink.key = "";
    const key = brought ? ClosetStore.keyHalf( brought ) : "";
    if ( brought && !key ) this.notice = "closet.bad_link_key";
    if ( this.state === "open" ) return;
    this.newKey = key;
    const has = await this.vault.has();
    // The key this browser already has: the link only offers a new PIN.
    const same = key && has && ( await this.kept.get( this.copyName() ) ) === ClosetStore.nameOf( DocsCrypto.parseToken( key ) );
    this.become( key && !same ? "new_pin" : has ? "locked" : "no_key" );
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
    input.value = "";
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
      this.problem( error.code === "pin_wrong" ? I18n.get( "closet.pin_wrong" ).replace( "{left}" , error.left ) : Dom.worded( error ) );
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
    const key = ClosetStore.keyHalf( at < 0 ? text : text.slice( at + ClosetLink.prefix.length ) );
    if ( !key ) {
      this.problem( I18n.get( "errors.closet_bad_key" ) );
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
      scope: this.me.scope,
      before: () => this.reconnect(),
      onSignedOut: () => Api.sessionEnded(),
    } );
    const store = new ClosetStore( token , api );
    store.sync.on( "change" , () => this.refreshSoon() );
    store.sync.on( "status" , ( status ) => {
      this.settled = status;
      this.paintStatus();
      this.refreshSync();
    } );
    this.used( true );
    this.store = store;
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
    this.store = null;
    this.settled = null;
    this.families = [];
    this.visits = [];
    ClosetLink.share = "";
    Undo.clear();
    // Nothing that was decrypted stays in the page, typed or drawn.
    [ "form-modal" , "confirm-modal" ].forEach( ( id ) => {
      const modal = bootstrap.Modal.getInstance( Dom.get( id ) );
      if ( modal ) modal.hide();
    } );
    Dom.clear( Dom.get( "form-modal-fields" ) );
    [ "families-list" , "sync-waiting" , "sync-conflicts" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
    Dom.get( "families-search" ).value = "";
    this.become( "locked" );
    await store.close();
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
    this.lock( true );
    return true;
  },

  // ---- the server -----------------------------------------------------------

  // Ahead of each request: after a start without the server, the page first
  // has to hear who is signed in now.
  async reconnect() {
    if ( this.connected() ) return;
    const me = await Api.me();
    if ( !me.authenticated ) {
      Api.sessionEnded();
      throw new Error( "signed out" );
    }
    if ( me.scope !== this.me.scope || me.id !== this.me.id ) {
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
      const had = await new VaultStore().get( "laptop:" + me.scope );
      if ( !had || !( await Api.checkClosetLaptop( had.laptop ) ).clear ) return false;
      await this.wipe( me.scope );
      return true;
    } catch ( error ) {
      return false;
    }
  },

  // The key, the offline copy and who was here, whatever state it is in.
  async wipe( scope ) {
    const kept = new VaultStore();
    const name = await kept.get( "copy:" + scope );
    await new ClosetVault( scope , kept ).erase();
    if ( this.store ) {
      const store = this.store;
      this.store = null;
      ClosetLink.share = "";
      await store.wipe();
    }
    if ( name ) await ClosetStore.wipeCopy( name );
    for ( const each of [ "copy:" , "laptop:" ] ) await kept.update( each + scope , () => null );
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
    await this.wipe( this.me.scope );
    return true;
  },

  async onRemove() {
    if ( !( await this.confirmWipe( "closet.remove_confirm" ) ) ) return;
    await this.wipe( this.me.scope );
    window.location.reload();
  },

  // ---- setting it up (admin) ------------------------------------------------

  async refreshSetup() {
    try {
      this.setup = await Api.closetStatus();
    } catch ( error ) {
      return;
    }
    const setup = this.setup;
    const key = !setup.has_url ? "closet.setup_no_url" : setup.ready ? "closet.setup_ready" : "closet.setup_no_key";
    Dom.text( Dom.get( "closet-setup-state" ) , I18n.get( key ) );
    const expires = setup.expires_at ? new Date( setup.expires_at ) : null;
    Dom.show( Dom.get( "closet-setup-expiry" ) , Boolean( expires ) );
    if ( expires ) Dom.text( Dom.get( "closet-setup-expiry" ) , I18n.get( "closet.setup_expires" ).replace( "{date}" , expires.toLocaleDateString() ) );
    const soon = expires && expires.getTime() - Date.now() < 45 * 24 * 3600 * 1000;
    Dom.show( Dom.get( "sync-expiry" ) , Boolean( soon ) );
    if ( soon ) Dom.text( Dom.get( "sync-expiry" ) , I18n.get( "closet.expires_soon" ).replace( "{date}" , expires.toLocaleDateString() ) );
  },

  async onSetup( event ) {
    event.preventDefault();
    const input = Dom.get( "closet-setup-key" );
    const text = input.value.trim();
    const key = ClosetStore.keyHalf( text );
    if ( !key ) {
      App.showError( I18n.get( "errors.closet_bad_key" ) );
      return;
    }
    try {
      // Only the API half leaves the browser. The other half opens records.
      await Api.setClosetKey( DocsCrypto.parseToken( text ).api_key );
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
      return;
    }
    input.value = "";
    await this.refreshSetup();
    Dom.toast( I18n.get( "closet.setup_saved" ) , "ok" );
    if ( this.store ) {
      this.store.sync.sync();
      return;
    }
    if ( await this.vault.has() ) return;
    this.newKey = key;
    this.become( "new_pin" );
    Nav.show( "families" );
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
    Dom.show( Dom.get( "closet-gate" ) , !open && this.state !== "loading" && this.screens.includes( Nav.current() ) );
    Dom.show( Dom.get( "closet-bar" ) , true );
    Dom.show( Dom.get( "closet-lock" ) , open );
    const missing = this.state === "no_key" && this.setup && !this.setup.ready;
    Dom.show( Dom.get( "closet-unlock-form" ) , this.state === "locked" );
    Dom.show( Dom.get( "closet-repin" ) , this.newKey !== "" );
    Dom.show( Dom.get( "closet-pin-form" ) , this.state === "new_pin" );
    Dom.show( Dom.get( "closet-no-key" ) , this.state === "no_key" && !missing );
    Dom.show( Dom.get( "closet-not-ready" ) , Boolean( missing ) );
    Dom.show( Dom.get( "closet-setup-link" ) , App.isAdmin( this.me ) );
    Dom.text( Dom.get( "closet-gate-heading" ) , I18n.get( "closet.heading_" + ( missing ? "not_ready" : this.state ) ) );
    this.problem( this.notice ? I18n.get( this.notice ) : "" );
    if ( !open ) {
      const input = { locked: "closet-pin" , new_pin: "closet-new-pin-one" }[ this.state ];
      if ( input && !Dom.get( "closet-gate" ).hidden ) Dom.get( input ).focus();
    }
    this.paintStatus();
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
    locked: "bi-lock", syncing: "bi-arrow-repeat", synced: "bi-cloud-check",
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
      const [ families , visits ] = [ await store.list( "clients" ) , await store.list( "visits" ) ];
      if ( this.store !== store ) return;
      this.families = families.records.sort( ( a , b ) => this.nameOf( a.data ).localeCompare( this.nameOf( b.data ) ) );
      this.visits = visits.records;
      this.broken = families.broken + visits.broken;
    } catch ( error ) {
      if ( this.store === store ) App.showError( Dom.worded( error ) );
      return;
    }
    this.paintFamilies();
    await this.refreshSync();
  },

  nameOf( data ) {
    return [ data.first_name , data.last_name ].filter( Boolean ).join( " " );
  },

  today() {
    const now = new Date( ClosetClock.now() );
    const two = ( number ) => String( number ).padStart( 2 , "0" );
    return { date: now.getFullYear() + "-" + two( now.getMonth() + 1 ) + "-" + two( now.getDate() ) , time: two( now.getHours() ) + ":" + two( now.getMinutes() ) };
  },

  paintFamilies() {
    const holder = Dom.get( "families-list" );
    if ( !this.store ) return;
    const words = Dom.get( "families-search" ).value.trim().toLowerCase().split( /\s+/ ).filter( Boolean );
    const found = this.families.filter( ( family ) => {
      const text = [ this.nameOf( family.data ) , family.data.phone , ( family.data.barcodes || [] ).join( " " ) , family.data.notes ].join( " " ).toLowerCase();
      return words.every( ( word ) => text.includes( word ) );
    } );
    const doubles = ClosetRecords.doubleVisits( this.visits );
    const shared = ClosetRecords.sharedBarcodes( this.families );
    const byFamily = new Map();
    this.visits.forEach( ( visit ) => byFamily.set( visit.data.client , ( byFamily.get( visit.data.client ) || [] ).concat( visit ) ) );
    Dom.swap( holder , ...found.slice( 0 , 100 ).map( ( family ) => this.familyRow( family , byFamily.get( family.id ) || [] , doubles , shared ) ) );
    Dom.text( Dom.get( "families-count" ) , I18n.get( this.families.length ? "closet.count" : "closet.empty" ).replace( "{shown}" , Math.min( found.length , 100 ) ).replace( "{total}" , this.families.length ) );
    Dom.show( Dom.get( "families-broken" ) , this.broken > 0 );
    Dom.text( Dom.get( "families-broken" ) , I18n.get( "closet.broken" ).replace( "{count}" , this.broken ) );
  },

  familyRow( family , visits , doubles , shared ) {
    const data = family.data;
    const badges = [];
    if ( family.pending || visits.some( ( visit ) => visit.pending ) ) badges.push( Dom.badge( I18n.get( "closet.badge_waiting" ) , "secondary" ) );
    if ( visits.some( ( visit ) => doubles.has( visit.id ) ) ) badges.push( Dom.badge( I18n.get( "closet.badge_double" ) , "warning" ) );
    if ( ( data.barcodes || [] ).some( ( code ) => shared.has( code ) ) ) badges.push( Dom.badge( I18n.get( "closet.badge_barcode" ) , "warning" ) );
    const last = visits.map( ( visit ) => visit.data.date ).sort().pop();
    const details = [ data.phone , ( data.barcodes || [] ).join( ", " ) , data.notes , last ? I18n.get( "closet.visits" ).replace( "{count}" , visits.length ).replace( "{date}" , last ) : "" ];
    const button = ( key , tone , run ) => Dom.el( "button" , { class: "btn btn-sm btn-outline-" + tone , text: I18n.get( key ) , attrs: { type: "button" } , on: { click: run } } );
    const actions = [];
    if ( family.readable ) {
      actions.push( button( "closet.check_in" , "primary" , () => this.onCheckIn( family ) ) );
      actions.push( button( "closet.edit" , "secondary" , () => this.onEditFamily( family ) ) );
      if ( App.isAdmin( this.me ) ) actions.push( button( "closet.delete" , "danger" , () => this.onDeleteFamily( family ) ) );
    }
    return Dom.el( "li" , { class: "list-group-item d-flex flex-wrap align-items-center gap-2" , children: [
      Dom.el( "div" , { class: "closet-family" , children: [
        Dom.el( "div" , { class: "fw-semibold d-flex flex-wrap gap-2" , children: [ Dom.el( "span" , { text: this.nameOf( data ) } ) ].concat( badges ) } ),
        Dom.el( "div" , { class: "small text-body-secondary text-break" , text: details.filter( Boolean ).join( " · " ) } ),
      ] } ),
      Dom.el( "div" , { class: "row-actions ms-auto" , attrs: { "data-write": "" , role: "group" , "aria-label": this.nameOf( data ) } , children: actions } ),
    ] } );
  },

  // Runs one change and puts it on the undo list.
  async save( label , run , undo ) {
    try {
      await Undo.run( { label: I18n.get( label ) , toast: true , do: run , undo: undo } );
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
    }
  },

  fields( family ) {
    const data = family ? family.data : {};
    return [
      { name: "first_name" , label: I18n.get( "closet.first_name" ) , value: data.first_name , required: true , maxLength: 80 },
      { name: "last_name" , label: I18n.get( "closet.last_name" ) , value: data.last_name , maxLength: 80 },
      { name: "phone" , label: I18n.get( "closet.phone" ) , value: data.phone , maxLength: 40 },
      { name: "barcodes" , label: I18n.get( "closet.barcodes" ) , value: ( data.barcodes || [] ).join( ", " ) , maxLength: 400 },
      { name: "notes" , label: I18n.get( "closet.notes" ) , value: data.notes , maxLength: 1000 },
    ];
  },

  async onEditFamily( family ) {
    const before = family ? family.data : null;
    await Dom.form( {
      title: I18n.get( family ? "closet.edit_heading" : "closet.add_heading" ),
      fields: this.fields( family ),
      save: async ( values ) => {
        const entered = { ...values , barcodes: values.barcodes.split( /[\s,]+/ ).filter( Boolean ) };
        const store = this.store;
        if ( !family ) {
          const id = DocsCrypto.newId();
          await Undo.run( {
            label: I18n.get( "closet.undo_add" ) , toast: true ,
            do: () => store.create( "clients" , entered , id ),
            undo: () => store.remove( "clients" , id ),
          } );
          return;
        }
        // Only what was changed here, so a field someone else edited while
        // the form was open keeps their edit.
        const changed = Object.keys( entered ).filter( ( name ) => !DocsSync.same( entered[ name ] , before[ name ] === undefined ? ( name === "barcodes" ? [] : "" ) : before[ name ] ) );
        if ( !changed.length ) return;
        const set = ( from ) => store.edit( "clients" , family.id , ( now ) => {
          const next = { ...now };
          changed.forEach( ( name ) => {
            if ( from[ name ] === undefined ) delete next[ name ];
            else next[ name ] = from[ name ];
          } );
          return next;
        } );
        await Undo.run( { label: I18n.get( "closet.undo_edit" ) , toast: true , do: () => set( entered ) , undo: () => set( before ) } );
      },
    } );
  },

  onDeleteFamily( family ) {
    const store = this.store;
    return this.save( "closet.undo_delete" , () => store.remove( "clients" , family.id ) , () => store.create( "clients" , family.data , family.id ) );
  },

  onCheckIn( family ) {
    const store = this.store;
    const id = DocsCrypto.newId();
    const visit = { client: family.id , ...this.today() , by: this.me.display_name };
    return this.save( "closet.undo_check_in" , () => store.create( "visits" , visit , id ) , () => store.remove( "visits" , id ) );
  },

  // ---- the Sync screen ------------------------------------------------------

  title( collection , id ) {
    const name = ( client ) => {
      const family = this.families.find( ( each ) => each.id === client );
      return family ? this.nameOf( family.data ) : I18n.get( "closet.unnamed" );
    };
    const visit = collection === "visits" ? this.visits.find( ( each ) => each.id === id ) : null;
    const text = collection === "clients" ? name( id ) : visit ? name( visit.data.client ) + ", " + visit.data.date : I18n.get( "closet.unnamed" );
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

  noteRow( note ) {
    const show = ( value ) => {
      if ( value === null || value === undefined || value === "" ) return I18n.get( "closet.nothing" );
      if ( Array.isArray( value ) ) return value.join( ", " ) || I18n.get( "closet.nothing" );
      if ( typeof value === "object" ) return note.collection === "clients" ? [ this.nameOf( value ) , value.phone , ( value.barcodes || [] ).join( ", " ) , value.notes ].filter( Boolean ).join( " · " ) : JSON.stringify( value );
      return String( value );
    };
    const lines = note.fields.map( ( field ) => Dom.el( "div" , { class: "small text-break" , text: note.deleted
      ? I18n.get( "closet.conflict_deleted" ).replace( "{dropped}" , () => show( field.dropped ) )
      : I18n.get( "closet.conflict_field" ).replace( "{field}" , () => I18n.get( "closet." + field.path ) || field.path ).replace( "{kept}" , () => show( field.kept ) ).replace( "{dropped}" , () => show( field.dropped ) ) } ) );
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
