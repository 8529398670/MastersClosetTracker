// The check-in screen: scan or type, see whether the family may come, say who
// is shopping, and check them in. Someone new is registered right here, so the
// desk never leaves the screen with people waiting.
const ClosetCheckIn = ClosetScreens.add( {
  view: "check-in",
  ADULT: FamilyForm.ADULT,
  // A scanner types at least this many letters in this time.
  SCAN_KEYS: 4,
  SCAN_MS: 150,
  // The family on the screen, as desk.checkInScreen gave it.
  at: null,
  touched: false,
  form: null,
  // What a family's phone says is different (desk.readCode), while they are on
  // the screen, or while a new family's form is.
  code: null,
  // The fields of it that the volunteer unticked.
  unticked: new Set(),

  init() {
    this.lookup = Dom.get( "check-in-lookup" );
    Dom.typed( this.lookup , () => this.onPause() , 220 );
    this.keys = 0;
    this.lookup.addEventListener( "keydown" , ( event ) => this.onKey( event ) );
    document.addEventListener( "keydown" , ( event ) => this.onStray( event ) );
    Dom.get( "check-in-clear" ).addEventListener( "click" , () => this.reset() );
    Dom.get( "check-in-new" ).addEventListener( "click" , () => this.openForm() );
    Dom.onPress( Dom.get( "check-in-create" ) , () => this.create() );
    Dom.get( "check-in-cancel" ).addEventListener( "click" , () => {
      this.closeForm();
      // Whoever was there before the form opened.
      Dom.show( Dom.get( "check-in-panel" ) , this.at !== null );
      this.lookup.focus();
    } );
    [ "check-in-button" , "check-in-anyway" ].forEach( ( id ) => Dom.onPress( Dom.get( id ) , () => this.checkIn( false ) ) );
    Dom.get( "check-in-edit" ).addEventListener( "click" , () => ClosetScreens.go( "clients" , { family: this.at.user.uuid , back: "check-in" } ) );
    ClosetPass.toggle( Dom.get( "check-in-pass-button" ) , Dom.get( "check-in-pass" ) , async () => ( { ...this.pass( 300 ) , info: await ClosetScreens.desk.phoneInfo( this.at.user.uuid , this.at.user.barcodes[ 0 ] ) } ) );
    Dom.get( "ticket-shopping-for" ).addEventListener( "input" , () => this.paintTicket() );
    Dom.get( "check-in-guest-tickets" ).addEventListener( "change" , () => this.paintTicket() );
    Dom.all( "input[data-limit]" ).forEach( ( input ) => input.addEventListener( "input" , () => this.paintTicket() ) );
    Dom.get( "check-in-panel" ).addEventListener( "input" , () => { this.touched = true; } );
  },

  open( { family } ) {
    if ( family && !( this.at && this.at.user.uuid === family ) ) this.load( family );
    else if ( !family && this.at ) this.reset();
    if ( !this.at && !this.form ) this.lookup.focus( { preventScroll: true } );
  },

  // Only what nobody types: whether they may come, and what is left.
  refresh() {
    if ( !this.at ) return;
    let now;
    try {
      now = ClosetScreens.desk.checkInScreen( this.at.user.uuid );
    } catch ( error ) {
      this.reset();
      App.showError( Dom.worded( error ) );
      return;
    }
    // Nobody touched the ticket yet: the whole family, as it is now.
    if ( !this.touched && !DocsSync.same( now.ticket , this.at.ticket ) ) {
      this.show( now );
      return;
    }
    this.at = now;
    this.takeWaiting();
    this.paintFamily();
  },

  // What the family changed on the website, unless a code from their phone is
  // being answered.
  takeWaiting() {
    if ( this.code && !this.code.link ) return;
    const next = ClosetScreens.desk.waitingEdit( this.at.user.uuid );
    if ( ( next && next.edit ) !== ( this.code && this.code.edit ) ) this.unticked.clear();
    this.code = next;
  },

  clear() {
    this.reset( false );
    this.closeForm();
  },

  editing() { return this.form !== null || ( this.at !== null && ( this.touched || !Dom.get( "check-in-change" ).hidden ) ); },

  // Empty and ready for the next scan.
  reset( ready = true ) {
    this.at = null;
    this.code = null;
    this.touched = false;
    this.lookup.value = "";
    this.keys = 0;
    Dom.show( Dom.get( "check-in-panel" ) , false );
    [ "check-in-results" , "check-in-who" , "check-in-verified" , "check-in-choice" , "check-in-people" , "check-in-balance" , "ticket-barcode" , "ticket-pass" , "check-in-flash-text" , "check-in-flash-print" , "check-in-wait-text" , "check-in-change" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
    Dom.show( Dom.get( "check-in-change" ) , false );
    Dom.get( "ticket-name" ).value = "";
    Dom.show( Dom.get( "check-in-flash" ) , false );
    ClosetPass.hide( Dom.get( "check-in-pass-button" ) , Dom.get( "check-in-pass" ) );
    if ( !ready ) return;
    if ( Nav.current() === this.view ) ClosetScreens.mark( null );
    this.closeForm();
    this.lookup.focus();
  },

  // printed: a visit whose ticket can be printed again from here.
  flash( text , bad , printed ) {
    const line = Dom.get( "check-in-flash" );
    line.className = "alert " + ( bad ? "alert-warning" : "alert-success" );
    Dom.text( Dom.get( "check-in-flash-text" ) , text );
    const button = printed && ClosetPrinter.can( printed ) && ClosetPrinter.button( printed , { class: "btn-sm ms-2" } );
    Dom.swap( Dom.get( "check-in-flash-print" ) , button );
    Dom.show( line , true );
    // Gone from the page by then: another message, or the closet locked.
    if ( button ) ClosetPrinter.pdfLink( printed , { class: "btn-sm ms-2" } ).then( ( link ) => { if ( link && button.isConnected ) button.after( link ); } );
  },

  // ---- finding someone ------------------------------------------------------

  // Typing stopped. A name is looked for as it is typed; a long number is a
  // card, from a scanner that does not press Enter.
  onPause() {
    const text = this.lookup.value.trim();
    if ( !ClosetScreens.desk ) return;
    if ( text.length < 2 ) {
      Dom.clear( Dom.get( "check-in-results" ) );
      return;
    }
    // A code still being typed does not read yet, and is left for Enter.
    if ( PhoneCode.is( text ) ) return this.fromCode( text , true );
    const barcode = ClosetPass.barcode( text ) , link = ClosetPass.secret( text );
    if ( link ) return this.byLink( link );
    if ( barcode ) return this.byBarcode( barcode );
    if ( PhoneCode.started( text ) || /^https?:/i.test( text ) ) return;
    if ( /^\d{6,}(-\d+)?$/.test( text ) ) return this.byBarcode( text );
    if ( /^\d+$/.test( text ) ) return;
    this.byName( text , false );
  },

  onKey( event ) {
    if ( event.key.length === 1 ) {
      if ( this.keys === 0 ) this.keysAt = Date.now();
      this.keys += 1;
    }
    if ( event.key !== "Enter" || event.isComposing ) return;
    event.preventDefault();
    const scanned = this.keys >= this.SCAN_KEYS && Date.now() - this.keysAt < this.SCAN_MS;
    this.keys = 0;
    const text = this.lookup.value.trim();
    if ( !text ) return;
    if ( PhoneCode.started( text ) && text.includes( "-" ) ) return this.fromCode( text , false );
    const barcode = ClosetPass.barcode( text ) , link = ClosetPass.secret( text );
    if ( link ) return this.byLink( link );
    if ( barcode ) return this.byBarcode( barcode );
    if ( scanned || /^\d+(-\d+)?$/.test( text ) ) return this.byBarcode( text );
    this.byName( text , true );
  },

  // The next card is scanned while some button has the focus. Its Enter would
  // press that button, so the scan goes to the search box from its first letter.
  onStray( event ) {
    if ( event.key.length !== 1 || !/[\p{L}\p{N}]/u.test( event.key ) || event.ctrlKey || event.metaKey || event.altKey ) return;
    if ( Nav.current() !== this.view || !ClosetScreens.desk || this.form || document.querySelector( ".modal.show" ) ) return;
    if ( event.target.closest && event.target.closest( "input, select, textarea" ) ) return;
    this.lookup.value = "";
    this.lookup.focus();
    this.keys = 1;
    this.keysAt = Date.now();
  },

  // The link on a ticket, or on the family's phone.
  byLink( { secret , number } ) {
    const { desk } = ClosetScreens;
    const family = desk.byLink( secret );
    if ( !family ) {
      this.reset();
      return this.flash( ClosetScreens.text( "link_nobody" ) , true );
    }
    this.load( family.id );
    if ( number && this.at ) this.flashTicket( number , desk.index.visitsOf( family.id ).filter( ( { data: { ticket } } ) => ticket && ticket.number === number ) );
  },

  byBarcode( code ) {
    const { index } = ClosetScreens.desk;
    const ticket = index.ticketCode( code );
    const visits = index.ticketVisits( ticket );
    // Of families that share a barcode, the one the ticket was for.
    const owners = new Set( visits.map( ( visit ) => visit.data.client_id ) );
    const holders = owners.size === 1 ? [ index.family( visits[ 0 ].data.client_id ) ] : index.byBarcode( ticket.barcode );
    if ( holders.length === 1 ) {
      this.load( holders[ 0 ].id );
      if ( ticket.number && this.at ) this.flashTicket( ticket.number , visits );
      return;
    }
    if ( holders.length ) return this.results( holders.map( ( family ) => index.summary( family ) ) , ClosetScreens.text( "shared_pick" ) );
    this.byName( code , true );
  },

  // Which check-in the scanned ticket is from.
  flashTicket( number , visits ) {
    const { index } = ClosetScreens.desk;
    if ( !visits.length ) return this.flash( ClosetScreens.text( "ticket_gone" , { number: number } ) , true );
    const when = visits.map( ( visit ) => index.checkInView( visit ) ).map( ( { date , time } ) => ClosetScreens.text( "ticket_when" , { date: date , time: time.slice( 0 , 5 ) } ) );
    if ( when.length > 1 ) return this.flash( ClosetScreens.text( "ticket_from_several" , { number: number , when: when.join( "; " ) } ) , true );
    this.flash( ClosetScreens.text( "ticket_from" , { number: number , when: when[ 0 ] } ) , false , visits[ 0 ].id );
  },

  // pick: load the only one found.
  byName( text , pick ) {
    const found = ClosetScreens.desk.search( text , 12 );
    if ( pick && found.length === 1 ) return this.load( found[ 0 ].uuid );
    this.results( found );
  },

  // code: goes along to whoever is picked.
  results( found , note , code = null ) {
    const holder = Dom.get( "check-in-results" );
    if ( !found.length ) {
      holder.replaceChildren( ClosetScreens.empty( ClosetScreens.text( "no_match" ) ) );
      return;
    }
    holder.replaceChildren( ...( note ? [ Dom.el( "p" , { text: note } ) ] : [] ) , Dom.el( "div" , { class: "list-group" , children: found.map( ( each ) => ClosetScreens.pick( each.name_string , each.barcodes[ 0 ] || "" , () => this.load( each.uuid , code ) ) ) } ) );
  },

  // ---- someone new ----------------------------------------------------------

  openForm( record ) {
    if ( !this.form || record ) {
      this.form = new FamilyForm( Dom.get( "check-in-form" ) , { badge: Dom.get( "check-in-form-verified" ) , values: ClosetScreens.values } );
      if ( record ) this.form.fill( record );
    }
    Dom.clear( Dom.get( "check-in-results" ) );
    Dom.show( Dom.get( "check-in-panel" ) , false );
    Dom.show( Dom.get( "check-in-new-panel" ) , true );
    Dom.reveal( Dom.get( "check-in-new-panel" ) );
    this.form.focus();
  },

  closeForm() {
    if ( this.form ) this.code = null;
    this.form = null;
    Dom.show( Dom.get( "check-in-new-panel" ) , false );
    [ "check-in-form" , "check-in-form-verified" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
  },

  // The code on a family's phone: a sign-up fills the form, for the volunteer to
  // check with them, and changes come up beside the family. quiet: it may only
  // be half typed.
  async fromCode( text , quiet ) {
    const { desk } = ClosetScreens;
    let code;
    try {
      code = await desk.readCode( text );
    } catch ( error ) {
      if ( !quiet ) this.flash( Dom.worded( error ) , true );
      return;
    }
    // Locked meanwhile, or the pause and Enter both read it.
    if ( ClosetScreens.desk !== desk || this.lookup.value.trim() !== text ) return;
    if ( code.barcode ) {
      const { index } = desk;
      const holders = index.byBarcode( index.ticketCode( code.barcode ).barcode );
      if ( holders.length === 1 ) return this.load( holders[ 0 ].id , code );
      this.reset();
      if ( holders.length ) this.results( holders.map( ( family ) => index.summary( family ) ) , ClosetScreens.text( "shared_pick" ) , code );
      else this.flash( ClosetScreens.text( "change_nobody" , { barcode: code.barcode } ) , true );
      return;
    }
    const known = desk.signedUp( code );
    if ( known ) return this.load( known.id , code );
    this.reset();
    const record = PhoneCode.record( { ...PhoneCode.sheet( {} ) , ...code.sheet } );
    this.openForm( record );
    this.code = code;
    this.flash( ClosetScreens.text( "code_filled" , { name: record.identity.first_name + " " + record.identity.last_name } ) );
  },

  async create() {
    const { desk } = ClosetScreens;
    if ( !this.form.valid() ) return;
    const entered = this.form.read();
    // Their phone keeps showing this code, which finds them from now on.
    if ( this.code && this.code.sign_up ) Object.assign( entered , { sign_up: this.code.sign_up , phone_edits: [ this.code.edit ] } );
    const id = DocsCrypto.newId();
    if ( !await ClosetScreens.save( "undo_add" , () => desk.register( entered , id ) , ClosetScreens.admin ? () => desk.remove( id ) : null ) ) return;
    if ( ClosetScreens.desk !== desk ) return;
    this.closeForm();
    this.load( id );
    if ( this.at ) this.flash( ClosetScreens.text( "created" , { name: this.at.user.name_string } ) );
  },

  // ---- the family on the screen ---------------------------------------------

  // code: what their phone says is different.
  load( id , code = null ) {
    let found;
    try {
      found = ClosetScreens.desk.checkInScreen( id );
    } catch ( error ) {
      this.reset();
      App.showError( Dom.worded( error ) );
      return;
    }
    this.reset();
    ClosetScreens.mark( { family: found.user.uuid } );
    this.code = code;
    this.unticked.clear();
    this.show( found );
    Dom.reveal( Dom.get( "check-in-panel" ) );
  },

  show( found ) {
    this.at = found;
    this.touched = false;
    const { ticket , user } = found;
    this.takeWaiting();
    Dom.get( "check-in-guest-tickets" ).checked = false;
    Dom.all( "input[data-limit]" ).forEach( ( input ) => { input.value = ticket[ input.getAttribute( "data-limit" ) ]; } );
    Dom.get( "ticket-name" ).value = ticket.family_name;
    Dom.text( Dom.get( "ticket-barcode" ) , user.barcodes[ 0 ] || "" );
    this.paintPeople();
    Dom.show( Dom.get( "check-in-panel" ) , true );
    this.paintFamily();
    this.countPeople();
    const style = ClosetScreens.values[ "ticket.style" ] , holder = Dom.get( "ticket-pass" );
    Dom.get( "ticket-foot" ).classList.toggle( "closet-ticket-with-pass" , style === "both" );
    Dom.get( "ticket-foot" ).classList.toggle( "closet-ticket-with-qr" , style === "qr" );
    Dom.show( Dom.get( "ticket-barcode" ) , style !== "qr" );
    Dom.show( holder , style !== "barcode" );
    if ( style !== "barcode" ) ClosetPass.draw( holder , { ...this.pass( 96 ) , ticket: style === "qr" } );
  },

  pass( size ) {
    return { site: ClosetScreens.values[ "ticket.public_url" ] , barcode: this.at.user.barcodes[ 0 ] , size: size };
  },

  paintFamily() {
    const { user , result } = this.at;
    Dom.text( Dom.get( "check-in-who" ) , ClosetScreens.text( "who" , { name: user.name_string , count: Math.max( user.family_size , user.family_members.length + 1 ) } ) );
    ClosetScreens.verified( Dom.get( "check-in-verified" ) , user.verified );
    // Too soon: serving them anyway is a choice, not the plain button. So is
    // another copy of the ticket they got.
    const last = user.check_ins[ user.check_ins.length - 1 ];
    this.paintWait( result.allowed , result.allowed ? "check-in-button" : "check-in-anyway" , result.allowed ? ClosetScreens.text( "cleared" ) : result.days_remaining ? ClosetScreens.count( "too_soon" , result.days_remaining ) : ClosetScreens.text( "too_soon_today" ) ,
      !result.allowed && last && ClosetPrinter.can( last.ULID ) && ClosetPrinter.button( last.ULID , { class: "btn-sm" } ) );
    this.paintChange();
    const { general , shoes , seasonals , accessories } = user.balance;
    const items = [ general.tops , general.bottoms , general.dresses , shoes , seasonals , accessories ];
    // The columns are in index.html, in this order.
    Dom.swap( Dom.get( "check-in-balance" ) , ...[ "available" , "limit" , "used" ].map( ( name ) => Dom.el( "tr" , { children: [
      Dom.el( "th" , { text: ClosetScreens.text( "balance_" + name ) , attrs: { scope: "row" } } ),
      ...items.map( ( line ) => Dom.el( "td" , { class: "text-end" , text: line[ name ] } ) ),
    ] } ) ) );
  },

  // The ticket's outline says whether they may come. The words are under it, or
  // only for screen readers when all is well. button: the one of the two check-in
  // buttons to offer, if any. The other keeps its room, so nothing moves.
  paintWait( allowed , button , text , ...choices ) {
    Dom.get( "closet-ticket" ).classList.toggle( "closet-ticket-cleared" , allowed );
    Dom.get( "closet-ticket" ).classList.toggle( "closet-ticket-early" , !allowed );
    Dom.get( "check-in-wait-text" ).classList.toggle( "visually-hidden" , allowed );
    Dom.text( Dom.get( "check-in-wait-text" ) , text );
    [ "check-in-button" , "check-in-anyway" ].forEach( ( id ) => Dom.get( id ).classList.toggle( "invisible" , id !== button ) );
    Dom.swap( Dom.get( "check-in-choice" ) , ...choices );
  },

  // ---- changes from their phone ----------------------------------------------

  // One value of a sheet, as words.
  worded( path , value ) {
    if ( path === "language" ) return value ? ClosetLanguages.of( value ).name : "";
    if ( path === "ticket_name" ) return ClosetScreens.text( value ? "choice_ticket_name_" + value : "ticket_name_closets" );
    if ( path !== PhoneCode.PEOPLE ) return String( value || "" );
    return value.map( ( { age , sex , spouse } ) => ClosetScreens.text( spouse ? "change_person_spouse" : "change_person" , {
      age: age < 0 ? ClosetScreens.text( "change_age_unknown" ) : age , sex: sex ? ClosetScreens.text( sex ).toLowerCase() : ClosetScreens.text( "change_sex_unknown" ),
    } ) ).join( "\n" );
  },

  paintChange() {
    const box = Dom.get( "check-in-change" );
    const { desk } = ClosetScreens;
    const family = desk.index.family( this.at.user.uuid );
    const changes = this.code && family.readable !== false ? desk.phoneChanges( family.id , this.code ) : {};
    const paths = PhoneCode.paths().filter( ( path ) => path in changes );
    Dom.show( box , paths.length > 0 );
    if ( !paths.length ) return Dom.clear( box );
    const now = PhoneCode.sheet( family.data );
    // The size is the count of the people, so those two go together.
    const pair = [ PhoneCode.SIZE , PhoneCode.PEOPLE ];
    const ticks = new Map();
    const label = ( path ) => ClosetScreens.text( path === "ticket_name" ? "setting_ticket_name" : "field_" + path.replaceAll( "." , "_" ) );
    const accept = ClosetScreens.button( ClosetScreens.text( "change_accept" ) , () => this.answer( paths.filter( ( path ) => !this.unticked.has( path ) ) ) , { tone: "success" , write: true } );
    const told = () => {
      ticks.forEach( ( { input , row } , path ) => {
        input.checked = !this.unticked.has( path );
        row.classList.toggle( "closet-change-out" , !input.checked );
      } );
      accept.disabled = paths.every( ( path ) => this.unticked.has( path ) );
    };
    const line = ( path ) => {
      const input = Dom.el( "input" , { class: "form-check-input" , attrs: { type: "checkbox" , "data-write": "" } , on: { change: () => {
        ( pair.includes( path ) ? pair : [ path ] ).forEach( ( each ) => this.unticked[ input.checked ? "delete" : "add" ]( each ) );
        told();
      } } } );
      const row = Dom.el( "tr" , { children: [
        Dom.el( "th" , { attrs: { scope: "row" } , children: [ Dom.el( "label" , { class: "closet-inline" , children: [ input , Dom.el( "span" , { text: label( path ) } ) ] } ) ] } ),
        cell( this.worded( path , now[ path ] ) , "text-body-secondary" ),
        cell( this.worded( path , changes[ path ] ) , "closet-change-new fw-semibold" ),
      ] } );
      ticks.set( path , { input: input , row: row } );
      return row;
    };
    const cell = ( text , tone ) => Dom.el( "td" , { class: "closet-change-value " + tone , text: text || "\u2014" } );
    box.replaceChildren(
      Dom.el( "h4" , { class: "h6" , text: ClosetScreens.text( "change_heading" ) } ),
      Dom.el( "p" , { class: "small mb-2" , text: ClosetScreens.text( "change_body" ) } ),
      Dom.el( "table" , { class: "table table-sm closet-changes" , children: [
        Dom.el( "thead" , { children: [ Dom.el( "tr" , { children: [ "change_field" , "change_now" , "change_new" ].map( ( key ) => Dom.el( "th" , { text: ClosetScreens.text( key ) , attrs: { scope: "col" } } ) ) } ) ] } ),
        Dom.el( "tbody" , { children: paths.map( line ) } ),
      ] } ),
      Dom.el( "div" , { class: "row-actions" , children: [
        accept,
        ClosetScreens.button( ClosetScreens.text( "change_ignore" ) , () => this.answer( [] ) , { write: true } ),
      ] } ) );
    told();
  },

  // accepted: the paths to save. None ignores them all.
  async answer( accepted ) {
    const { desk } = ClosetScreens;
    const { code } = this , id = this.at.user.uuid;
    if ( this.answering ) return;
    this.answering = true;
    let done;
    const saved = await ClosetScreens.save( accepted.length ? "undo_edit" : "undo_ignore" , async () => { done = await desk.answerPhone( id , code , accepted ); } , () => desk.update( id , done.after , done.before ) );
    this.answering = false;
    if ( !saved || ClosetScreens.desk !== desk || !this.at || this.at.user.uuid !== id ) return;
    this.code = null;
    // The ticket is for the family as it is now, unless someone filled it in.
    if ( this.touched ) this.refresh();
    else this.show( desk.checkInScreen( id ) );
    if ( accepted.length ) this.flash( ClosetScreens.text( "change_accepted" ) );
  },

  // ---- who is shopping ------------------------------------------------------

  // The family by age and sex. Someone with no age or sex on file, and anyone
  // the family size counts but nobody listed, is unknown.
  kinds( user ) {
    const count = { boys: 0 , girls: 0 , men: 0 , women: 0 , unknown: 0 };
    let spouse = null;
    user.family_members.forEach( ( { age , sex , spouse: married } ) => {
      if ( age < 0 ) count.unknown += 1;
      else if ( !spouse && married && age >= this.ADULT ) spouse = { sex: sex };
      else count[ age < this.ADULT ? { male: "boys" , female: "girls" }[ sex ] || "unknown" : { male: "men" , female: "women" }[ sex ] || "unknown" ] += 1;
    } );
    count.unknown += Math.max( user.family_size - 1 - user.family_members.length , 0 );
    return { count: count , spouse: spouse };
  },

  // Only for this visit: none of it changes the family's record. The holder's
  // own sex is not on file, so they count as nobody's man or woman.
  paintPeople() {
    const { count , spouse } = this.kinds( this.at.user );
    this.spouse = spouse;
    const toggle = ( kind , label ) => {
      const button = ClosetScreens.button( label , () => {
        const on = button.getAttribute( "aria-pressed" ) !== "true";
        button.setAttribute( "aria-pressed" , String( on ) );
        button.classList.toggle( "active" , on );
        this.touched = true;
        this.countPeople();
      } , { tone: "outline-primary" , class: "active" } );
      button.setAttribute( "aria-pressed" , "true" );
      button.setAttribute( "data-shopper" , kind );
      return button;
    };
    const number = ( kind , start ) => {
      const input = Dom.el( "input" , { class: "form-control" , attrs: { type: "number" , min: "0" , max: "1000" , "data-people": kind } } );
      input.value = start;
      const label = Dom.el( "span" );
      const told = () => Dom.text( label , ClosetScreens.count( "people_" + kind , this.number( input ) ) );
      input.addEventListener( "input" , () => { told(); this.countPeople(); } );
      told();
      return Dom.el( "label" , { class: "closet-people" + ( kind === "guests" ? " closet-people-guests" : "" ) , children: [ label , input ] } );
    };
    Dom.swap( Dom.get( "check-in-people" ),
      toggle( "self" , ClosetScreens.text( "self" ) ),
      spouse && toggle( "spouse" , ClosetScreens.text( { male: "husband" , female: "wife" }[ spouse.sex ] || "spouse" ) ),
      ...Object.keys( count ).filter( ( kind ) => count[ kind ] ).map( ( kind ) => number( kind , count[ kind ] ) ),
      number( "guests" , 0 ) );
  },

  number( input ) {
    return input && /^\d+$/.test( input.value ) ? Math.min( Number( input.value ) , 1000 ) : 0;
  },

  people( kind ) {
    return this.number( Dom.get( "check-in-people" ).querySelector( '[data-people="' + kind + '"]' ) );
  },

  shops( kind ) {
    return Boolean( Dom.get( "check-in-people" ).querySelector( '[data-shopper="' + kind + '"][aria-pressed="true"]' ) );
  },

  // The ticket is for everyone but guests.
  countPeople() {
    const listed = [ "boys" , "girls" , "men" , "women" , "unknown" ].reduce( ( sum , kind ) => sum + this.people( kind ) , 0 );
    Dom.get( "ticket-shopping-for" ).value = listed + ( this.shops( "self" ) ? 1 : 0 ) + ( this.shops( "spouse" ) ? 1 : 0 );
    this.paintTicket();
  },

  // ---- the ticket -----------------------------------------------------------

  // The words around each number, in the family's language. The numbers are
  // fields, and keep their focus.
  paintTicket() {
    if ( !this.at ) return;
    const code = ClosetLanguages.of( this.at.ticket.language ).code;
    const { rtl } = ClosetLanguages.of( code );
    const phrase = ( name ) => ClosetLanguages.phrase( code , name );
    const limit = ( name ) => this.number( document.querySelector( 'input[data-limit="' + name + '"]' ) );
    const line = ( id , text ) => {
      const node = Dom.get( id );
      const [ before , after ] = text.split( "%d" );
      node.dir = rtl ? "rtl" : "ltr";
      Dom.text( node.firstElementChild , before );
      Dom.text( node.lastElementChild , after || "" );
    };
    const some = ( name , count ) => "( %d ) " + phrase( name + ( count === 1 ? "_singular" : "_plural" ) );
    const people = this.number( Dom.get( "ticket-shopping-for" ) );
    const guests = this.people( "guests" );
    const own = Dom.get( "check-in-guest-tickets" ).checked;

    line( "ticket-line-people" , phrase( "family_size" ) );
    line( "ticket-line-total" , phrase( "total_items" ) );
    line( "ticket-line-guests" , phrase( guests === 1 ? "guests_line_singular" : "guests_line_plural" ) );
    line( "ticket-line-clothing" , phrase( "clothing_items" ) );
    line( "ticket-line-pants" , phrase( "pants_limit" ) );
    line( "ticket-line-shoes" , some( "shoe" , limit( "shoes_limit" ) ) );
    line( "ticket-line-accessories" , some( "accessory" , limit( "accessories_limit" ) ) );
    line( "ticket-line-seasonals" , some( "seasonal" , limit( "seasonal_limit" ) ) );
    Dom.text( Dom.get( "ticket-per-person" ) , phrase( "per_person" ) );
    Dom.get( "ticket-per-person" ).dir = rtl ? "rtl" : "ltr";
    Dom.get( "closet-ticket" ).lang = code;

    Dom.text( Dom.get( "ticket-total" ) , limit( "clothing_per_person" ) * people );
    Dom.text( Dom.get( "ticket-guests" ) , guests );
    Dom.show( Dom.get( "ticket-line-guests" ) , guests > 0 && !own );
    Dom.show( Dom.get( "check-in-guest-tickets-line" ) , guests > 0 );
    const notes = [];
    if ( people === 0 ) notes.push( ClosetScreens.text( "nobody_shopping" ) );
    if ( guests > 0 ) notes.push( ClosetScreens.count( own ? "guests_own" : people ? "guests_listed" : "guests_only" , guests ) );
    Dom.text( Dom.get( "check-in-guest-note" ) , notes.join( " " ) );
    this.fit();
  },

  // Long phrases shrink until each line fits, as they do on paper.
  fit() {
    const shrink = ( node , smallest , fits ) => {
      node.style.fontSize = "";
      let size = parseFloat( getComputedStyle( node ).fontSize );
      while ( size > smallest && !fits( node ) ) {
        size -= 0.5;
        node.style.fontSize = size + "px";
      }
    };
    [ "ticket-line-people" , "ticket-line-total" , "ticket-line-guests" ].forEach( ( id ) => shrink( Dom.get( id ) , 9 , ( node ) => node.scrollWidth <= node.clientWidth ) );
    shrink( Dom.get( "ticket-each" ) , 9 , ( node ) => node.offsetWidth <= node.parentElement.clientWidth );
  },

  // ---- checking in ----------------------------------------------------------

  request( again ) {
    const request = {
      shopping_for: this.number( Dom.get( "ticket-shopping-for" ) ),
      family_name: Dom.get( "ticket-name" ).value.trim(),
      language: this.at.ticket.language,
      print_guest_tickets: Dom.get( "check-in-guest-tickets" ).checked,
      again: again,
      guests: this.people( "guests" ),
    };
    Dom.all( "input[data-limit]" ).forEach( ( input ) => { request[ input.getAttribute( "data-limit" ) ] = this.number( input ); } );
    ClosetRules.PEOPLE.forEach( ( kind ) => { request[ kind ] = this.people( kind ); } );
    if ( this.shops( "spouse" ) && this.spouse.sex === "male" ) request.men += 1;
    if ( this.shops( "spouse" ) && this.spouse.sex === "female" ) request.women += 1;
    return request;
  },

  async checkIn( again ) {
    const { desk } = ClosetScreens;
    const family = this.at.user.uuid;
    const request = this.request( again );
    const id = DocsCrypto.newId();
    const run = () => desk.checkIn( family , request , id );
    let visit;
    try {
      if ( ClosetScreens.admin ) await Undo.run( { label: ClosetScreens.text( "undo_check_in" ) , toast: true , do: async () => { visit = await run(); } , undo: () => desk.removeVisit( id ) } );
      else visit = await run();
    } catch ( error ) {
      if ( error.code !== "closet_recent_visit" ) App.showError( Dom.worded( error ) );
      else if ( this.at && this.at.user.uuid === family ) this.askAgain( error.visit_id );
      return;
    }
    if ( ClosetScreens.desk !== desk ) return;
    this.reset();
    this.flash( ClosetScreens.text( "checked_in" , { name: visit.name , date: visit.date , time: visit.time.slice( 0 , 5 ) } ) , false , id );
    // Not waited for: the next family can be looked up meanwhile.
    ClosetPrinter.visit( id , true );
  },

  // They were checked in a moment ago, here or by another volunteer.
  askAgain( visit_id ) {
    this.paintFamily();
    // Asked under the ticket, where a double click on Check in does not land.
    this.paintWait( false , null , ClosetScreens.text( "just_checked_in" ),
      ClosetPrinter.can( visit_id ) && ClosetPrinter.button( visit_id , { class: "btn-sm" } ),
      ClosetScreens.button( ClosetScreens.text( "check_in_again" ) , () => this.checkIn( true ) , { tone: "warning" , class: "btn-sm" , write: true } ) );
    // On a phone the ticket is further down than the button that was pressed.
    Dom.reveal( Dom.get( "check-in-choice" ) );
  },
} );
