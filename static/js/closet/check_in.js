// The check-in screen: scan or type, see whether the family may come, say who
// is shopping, and check them in. Someone new is registered right here, so the
// desk never leaves the screen with people waiting.
const ClosetCheckIn = ClosetScreens.add( {
  view: "check-in",
  ADULT: 18,
  // A scanner types at least this many letters in this time.
  SCAN_KEYS: 4,
  SCAN_MS: 150,
  // The family on the screen, as desk.checkInScreen gave it.
  at: null,
  touched: false,
  form: null,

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
    Dom.onPress( Dom.get( "check-in-button" ) , () => this.checkIn( false ) );
    Dom.get( "check-in-edit" ).addEventListener( "click" , () => ClosetScreens.go( "clients" , { family: this.at.user.uuid , back: "check-in" } ) );
    ClosetPass.toggle( Dom.get( "check-in-pass-button" ) , Dom.get( "check-in-pass" ) , () => this.pass( 240 ) );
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
    this.paintFamily();
  },

  clear() {
    this.reset( false );
    this.closeForm();
  },

  editing() { return this.form !== null || ( this.at !== null && this.touched ); },

  // Empty and ready for the next scan.
  reset( ready = true ) {
    this.at = null;
    this.touched = false;
    this.lookup.value = "";
    this.keys = 0;
    Dom.show( Dom.get( "check-in-panel" ) , false );
    [ "check-in-results" , "check-in-who" , "check-in-verified" , "check-in-choice" , "check-in-people" , "check-in-balance" , "ticket-barcode" , "ticket-pass" , "check-in-flash-text" , "check-in-flash-print" , "check-in-wait-text" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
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
    Dom.swap( Dom.get( "check-in-flash-print" ) , printed && ClosetPrinter.can( printed ) && ClosetPrinter.button( printed , { class: "btn-sm ms-2" } ) );
    Dom.show( line , true );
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
    if ( Presignup.is( text ) ) return this.fromCode( text , true );
    const barcode = ClosetPass.barcode( text );
    if ( barcode ) return this.byBarcode( barcode );
    if ( Presignup.started( text ) || /^https?:/i.test( text ) ) return;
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
    if ( Presignup.started( text ) && text.includes( "-" ) ) return this.fromCode( text , false );
    const barcode = ClosetPass.barcode( text );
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

  results( found , note ) {
    const holder = Dom.get( "check-in-results" );
    if ( !found.length ) {
      holder.replaceChildren( ClosetScreens.empty( ClosetScreens.text( "no_match" ) ) );
      return;
    }
    holder.replaceChildren( ...( note ? [ Dom.el( "p" , { text: note } ) ] : [] ) , Dom.el( "div" , { class: "list-group" , children: found.map( ( each ) => ClosetScreens.pick( each.name_string , each.barcodes[ 0 ] || "" , () => this.load( each.uuid ) ) ) } ) );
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
    this.form = null;
    Dom.show( Dom.get( "check-in-new-panel" ) , false );
    [ "check-in-form" , "check-in-form-verified" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
  },

  // A family's pre-signup code: their answers fill the form, for the volunteer
  // to check with them. quiet: it may only be half typed.
  async fromCode( text , quiet ) {
    const { desk } = ClosetScreens;
    let record;
    try {
      record = await Presignup.read( text );
    } catch ( error ) {
      if ( !quiet ) this.flash( Dom.worded( error ) , true );
      return;
    }
    // Locked meanwhile, or the pause and Enter both read it.
    if ( ClosetScreens.desk !== desk || this.lookup.value.trim() !== text ) return;
    this.reset();
    this.openForm( record );
    this.flash( ClosetScreens.text( "code_filled" , { name: record.identity.first_name + " " + record.identity.last_name } ) );
  },

  async create() {
    const { desk } = ClosetScreens;
    if ( !this.form.valid() ) return;
    const entered = this.form.read();
    const id = DocsCrypto.newId();
    if ( !await ClosetScreens.save( "undo_add" , () => desk.register( entered , id ) , ClosetScreens.admin ? () => desk.remove( id ) : null ) ) return;
    if ( ClosetScreens.desk !== desk ) return;
    this.closeForm();
    this.load( id );
    if ( this.at ) this.flash( ClosetScreens.text( "created" , { name: this.at.user.name_string } ) );
  },

  // ---- the family on the screen ---------------------------------------------

  load( id ) {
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
    this.show( found );
    Dom.reveal( Dom.get( "check-in-panel" ) );
  },

  show( found ) {
    this.at = found;
    this.touched = false;
    const { ticket , user } = found;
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
    Dom.get( "check-in-wait" ).className = "alert " + ( result.allowed ? "alert-success" : "alert-danger" );
    Dom.text( Dom.get( "check-in-wait-text" ) , result.allowed ? ClosetScreens.text( "cleared" ) : result.days_remaining ? ClosetScreens.count( "too_soon" , result.days_remaining ) : ClosetScreens.text( "too_soon_today" ) );
    // Too soon: serving them anyway is a choice, not the plain button. So is
    // another copy of the ticket they got.
    const last = user.check_ins[ user.check_ins.length - 1 ];
    Dom.show( Dom.get( "check-in-button" ) , result.allowed );
    Dom.swap( Dom.get( "check-in-choice" ) , ...( result.allowed ? [] : [ last && ClosetPrinter.can( last.ULID ) && ClosetPrinter.button( last.ULID ) , ClosetScreens.button( ClosetScreens.text( "check_in_anyway" ) , () => this.checkIn( false ) , { tone: "warning" , write: true } ) ] ) );
    const { general , shoes , seasonals , accessories } = user.balance;
    const rows = { tops: general.tops , bottoms: general.bottoms , dresses: general.dresses , shoes: shoes , seasonals: seasonals , accessories: accessories };
    Dom.swap( Dom.get( "check-in-balance" ) , ...Object.entries( rows ).map( ( [ item , line ] ) => Dom.el( "tr" , { children: [
      Dom.el( "th" , { text: ClosetScreens.text( "item_" + item ) , attrs: { scope: "row" } } ),
      ...[ "available" , "limit" , "used" ].map( ( name ) => Dom.el( "td" , { class: "text-end" , text: line[ name ] } ) ),
    ] } ) ) );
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
    Dom.show( Dom.get( "check-in-button" ) , false );
    Dom.swap( Dom.get( "check-in-choice" ),
      Dom.el( "span" , { text: ClosetScreens.text( "just_checked_in" ) } ),
      ClosetPrinter.can( visit_id ) && ClosetPrinter.button( visit_id ),
      ClosetScreens.button( ClosetScreens.text( "check_in_again" ) , () => this.checkIn( true ) , { tone: "warning" , write: true } ) );
  },
} );
