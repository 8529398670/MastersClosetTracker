// Codes to try a scanner or a phone with: what tickets hold for families of
// different sizes, all invented, drawn as wide as asked. Scanned here, each
// one says that it was read.
const ClosetScannerTest = ClosetScreens.add( {
  view: "scanner-test",
  admins: true,

  // What each column's QR codes hold: a choice of ticket.code_holds, or with the
  // info inside, one of ticket.phone_info. Smallest first.
  HOLDS: [ "number" , "link" , "minimal" , "all" ],
  // In inches. A ticket's is 1.2 (print_page.js).
  WIDTHS: [ 0.8 , 1 , 1.2 , 1.4 , 1.8 , 2.4 ],
  // As on a family's twelfth ticket.
  NUMBER: 12,
  // A scanner that does not press Enter is done after this long.
  PAUSE_MS: 1000,

  // The codes shown: { text , node , read }.
  codes: [],

  init() {
    this.field = Dom.get( "scanner-test-field" );
    this.width = Dom.get( "scanner-test-width" );
    this.width.replaceChildren( ...this.WIDTHS.map( ( wide ) => Dom.el( "option" , { text: ClosetScreens.text( wide === 1.2 ? "scanner_width_ticket" : "scanner_width" , { width: wide } ) , attrs: { value: String( wide ) } } ) ) );
    this.width.value = "1.2";
    this.width.addEventListener( "change" , () => this.paint() );
    this.field.addEventListener( "input" , () => {
      window.clearTimeout( this.timer );
      if ( !this.found() ) this.timer = window.setTimeout( () => this.scanned() , this.PAUSE_MS );
    } );
    this.field.addEventListener( "keydown" , ( event ) => {
      if ( event.key !== "Enter" || event.isComposing ) return;
      event.preventDefault();
      this.scanned();
    } );
    Dom.onPress( Dom.get( "scanner-test-print" ) , () => this.print() );
    Dom.onPress( Dom.get( "scanner-test-tickets" ) , () => this.printTickets() );
  },

  open() { return this.paint(); },

  // Drawing them again forgets what was read, so only for other settings.
  refresh() {
    if ( this.drawn !== this.settings() ) this.paint();
  },

  // What the codes depend on.
  settings() {
    const { desk , values } = ClosetScreens;
    return JSON.stringify( [ desk.websiteKey ? desk.websiteKey.public : "" , ...[ "public_url" , "code_holds" , "fill_form" , "name_by_family" ].map( ( name ) => values[ "ticket." + name ] ) , ClosetLook.of( values ) ] );
  },

  clear() {
    window.clearTimeout( this.timer );
    this.asked = null;
    this.codes = [];
    this.field.value = "";
    [ "scanner-test-note" , "scanner-test-state" , "scanner-test-codes" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
  },

  // ---- the families ---------------------------------------------------------

  // Nobody's: { label , family } with as much as desk.familyInfo reads.
  families() {
    const ages = [ 38 , 3 , 7 , 12 , 16 , 1 , 9 , 14 , 5 , 17 , 0 , 11 , 68 , 71 ];
    const made = ( people , more ) => {
      // No family has such an id, so the link opens nothing.
      const data = {
        identity: { first_name: "Maria" , middle_name: "" , last_name: "Sample" , address: { street_number: "123" , street_name: "Maple St" , city: "Dayton" , state: "OH" , zipcode: "45424" } },
        phone_number: "937-555-0142" , email_address: "maria@example.org" , language: "en" , family_size: people,
        family_members: ages.slice( 0 , people - 1 ).map( ( age , at ) => ( { age: age , sex: at % 2 ? "female" : "male" , spouse: at === 0 } ) ),
        ...more,
      };
      return { id: "scanner-test-" + people , data: data , name: ClosetRules.name( data ) };
    };
    return [
      { label: ClosetScreens.count( "scanner_people" , 1 ) , family: made( 1 ) },
      { label: ClosetScreens.count( "scanner_people" , 4 ) , family: made( 4 ) },
      { label: ClosetScreens.count( "scanner_people" , 8 ) , family: made( 8 ) },
      { label: ClosetScreens.text( "scanner_people_long" , { count: 15 } ) , family: made( 15 , {
        identity: { first_name: "Maximiliana-Alexandria" , middle_name: "Guadalupe" , last_name: "Sample-Fernandez" , address: { street_number: "12345" , street_name: "North Meadowbrook Crossing Apt 214" , city: "Huber Heights" , state: "OH" , zipcode: "45424" } },
        email_address: "maximiliana.sample@longexample.org",
      } ) },
    ];
  },

  // A barcode of nobody: the closet's own start with 9.
  barcode( row , column ) { return "00000000" + row + column; },

  // ---- the codes ------------------------------------------------------------

  async paint() {
    const { desk , values } = ClosetScreens;
    this.clear();
    const asked = {};
    this.asked = asked;
    this.drawn = this.settings();
    const site = values[ "ticket.public_url" ];
    // Without the website, a ticket holds only the barcode.
    const holds = site && desk.websiteKey ? this.HOLDS : this.HOLDS.slice( 0 , 1 );
    Dom.text( Dom.get( "scanner-test-note" ) , holds.length > 1 ? "" : ClosetScreens.text( "scanner_no_website" ) );
    Dom.text( Dom.get( "scanner-test-state" ) , ClosetScreens.text( "scanner_drawing" ) );
    this.field.focus();
    const wide = Number( this.width.value ) , holder = Dom.get( "scanner-test-codes" );
    try {
      const codes = [ this.lines( this.barcode( 0 , 1 ) , wide ) ];
      holder.append( this.row( ClosetScreens.text( "scanner_barcode" ) , codes ) );
      for ( const [ at , { label , family } ] of this.families().entries() ) {
        const cells = await Promise.all( holds.map( async ( much , column ) => {
          const barcode = this.barcode( at + 1 , column + 1 );
          const info = await desk.familyInfo( family , barcode , [ "number" , "link" ].includes( much ) ? { ...values , "ticket.code_holds": much } : { ...values , "ticket.code_holds": "info" , "ticket.phone_info": much } );
          return this.square( much , ClosetPass.code( site , barcode , this.NUMBER , info ) , wide );
        } ) );
        // Locked, or another width was picked, meanwhile.
        if ( this.asked !== asked ) return;
        codes.push( ...cells );
        holder.append( this.row( label , cells ) );
      }
      this.codes = codes;
      this.count();
    } catch ( error ) {
      if ( this.asked === asked ) App.showError( Dom.worded( error ) );
    }
  },

  row( label , cells ) {
    return Dom.el( "section" , { class: "scanner-row" , children: [
      Dom.el( "h3" , { class: "h6" , text: label } ),
      Dom.el( "div" , { class: "scanner-cells" , children: cells.map( ( each ) => each.node ) } ),
    ] } );
  },

  // One code: its picture, wide by high inches, and what it is.
  code( text , picture , wide , high , title , size ) {
    picture.style.width = wide + "in";
    picture.style.height = high + "in";
    return { text: text , read: false , node: Dom.el( "figure" , { class: "scanner-code" , children: [
      Dom.el( "div" , { class: "scanner-picture" , children: [ picture ] } ),
      Dom.el( "figcaption" , { children: [ Dom.el( "strong" , { text: title } ) , Dom.el( "span" , { text: size } ) ] } ),
    ] } ) };
  },

  async square( much , text , wide ) {
    await ClosetPass.ready;
    const across = ClosetPass.layout( text , undefined , true ).getModuleCount();
    const title = ClosetScreens.text( [ "number" , "link" ].includes( much ) ? "choice_ticket_code_holds_" + much : "scanner_info_" + much );
    const picture = Dom.el( "img" , { attrs: { alt: title , src: await ClosetPass.picture( text ) } } );
    await picture.decode();
    return this.code( text , picture , wide , wide , title , ClosetScreens.text( "scanner_size" , { squares: across , letters: text.length } ) );
  },

  // A barcode, as much smaller or larger than a ticket's as the squares are.
  lines( text , wide ) {
    const { path , across } = ClosetPrintPage.bars( text );
    const svg = ClosetPrintPage.node( "svg" , { viewBox: "0 0 " + across + " 10" , preserveAspectRatio: "none" , role: "img" , "aria-label": text } );
    svg.append( ClosetPrintPage.node( "path" , { d: path } ) );
    return this.code( text , svg , 1.5 * wide / 1.2 , 0.4 * wide / 1.2 , text , "" );
  },

  // ---- scanning -------------------------------------------------------------

  // Marks the code that the field holds, whatever Caps Lock did to it.
  found() {
    const typed = this.field.value.trim().toLowerCase();
    const code = typed && this.codes.find( ( { text } ) => text.toLowerCase() === typed );
    if ( !code ) return false;
    code.read = true;
    code.node.classList.add( "scanner-read" );
    this.field.value = "";
    this.count();
    return true;
  },

  scanned() {
    window.clearTimeout( this.timer );
    const text = this.field.value.trim();
    if ( !text || this.found() ) return;
    this.field.value = "";
    Dom.text( Dom.get( "scanner-test-state" ) , ClosetScreens.text( "scanner_other" , { count: text.length , text: text.length > 80 ? text.slice( 0 , 80 ) + "…" : text } ) );
  },

  count() {
    Dom.text( Dom.get( "scanner-test-state" ) , ClosetScreens.text( "scanner_read" , { read: this.codes.filter( ( each ) => each.read ).length , all: this.codes.length } ) );
  },

  // ---- printing -------------------------------------------------------------

  // The codes on Letter paper, as they are on the screen.
  async print() {
    if ( !this.codes.length ) return;
    const page = Dom.el( "div" , { class: "scanner-page" , children: [
      Dom.el( "h2" , { text: ClosetScreens.text( "scanner_heading" ) } ),
      Dom.el( "p" , { text: ClosetScreens.text( "scanner_print_note" , { width: this.width.value } ) } ),
      Dom.get( "scanner-test-codes" ).cloneNode( true ),
    ] } );
    try {
      await ClosetPrintPage.show( ( sheet ) => sheet.append( page ) , "8.5in 11in" , "0.5in" );
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
    }
    this.field.focus();
  },

  // A whole ticket for each family, as this closet prints them now.
  async printTickets() {
    const { desk , values } = ClosetScreens;
    try {
      const tickets = await Promise.all( this.families().map( async ( { family } , at ) => {
        const barcode = this.barcode( at + 1 , 9 );
        return ClosetPrinter.sample( values , { name: desk.ticketName( family ) , people: family.data.family_size , barcode: barcode , number: this.NUMBER , info: await desk.familyInfo( family , barcode ) } );
      } ) );
      if ( ClosetScreens.desk !== desk ) return;
      if ( await ClosetPrinter.print( tickets , values ) === "printer" ) Dom.toast( ClosetScreens.count( "printed" , tickets.length ) , "ok" );
    } catch ( error ) {
      App.showError( ClosetPrinter.reason( error ) );
    }
    this.field.focus();
  },
} );
