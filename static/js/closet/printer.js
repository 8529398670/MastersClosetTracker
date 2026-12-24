// Printing tickets: through the laptop's print helper (cmd/client), or,
// without it, in the browser's own print window (print_page.js). Either way
// the ticket is worded here, from the visit's record.
const ClosetPrinter = {
  // The print helper (cmd/client). Also in the server's security policy and
  // in cmd/client/serve.go, which answers this closet's origin only.
  HELPER: "http://127.0.0.1:5961",
  // Longer than the helper gives the printer.
  WAIT_MS: 60 * 1000,

  // ---- the ticket -----------------------------------------------------------

  // The pages of a visit: the family's ticket, unless nobody of it shopped,
  // and one for each guest when asked for. record: the visit as it is stored.
  // Its ticket was kept with it, so printing again gives the same. info: from
  // desk.ticketInfo, for the family's own ticket and never a guest's.
  tickets( record , values , info = "" ) {
    const { ticket , name , shopping_for , guests } = record;
    // A visit from before tickets were kept has none.
    if ( !ticket ) return [];
    const own = ticket.print_guest_tickets;
    const pages = shopping_for ? [ this.page( ticket , { people: shopping_for , guests: own ? 0 : guests , info: info } , values ) ] : [];
    for ( let guest = 1; own && guest <= guests; guest += 1 ) pages.push( this.page( ticket , { people: 1 , guest: guest , numbered: ticket.family_name !== "" && ticket.family_name !== name } , values ) );
    return pages;
  },

  // numbered: the guest's number goes after the name too, which a ticket
  // without the full name has.
  page( ticket , { people , guests = 0 , guest = 0 , numbered = false , info = "" } , values ) {
    const { code , rtl } = ClosetLanguages.of( ticket.language );
    const style = values[ "ticket.style" ] , site = values[ "ticket.public_url" ];
    const line = ( name , count ) => ClosetLanguages.phrase( code , name ).replace( "%d" , count );
    const some = ( name , count ) => "( " + count + " ) " + line( name + ( count === 1 ? "_singular" : "_plural" ) , count );
    return {
      rtl: rtl,
      guest: guest ? line( "guest" , guest ) : "",
      family: line( "family_size" , people ),
      total: line( "total_items" , ticket.clothing_per_person * people ),
      guests: guests ? line( guests === 1 ? "guests_line_singular" : "guests_line_plural" , guests ) : "",
      each: line( "per_person" ),
      items: [
        { text: line( "clothing_items" , ticket.clothing_per_person ) },
        { text: line( "pants_limit" , ticket.pants_limit ) , inner: true },
        { text: some( "shoe" , ticket.shoes_limit ) },
        { text: some( "accessory" , ticket.accessories_limit ) },
        { text: some( "seasonal" , ticket.seasonal_limit ) },
      ],
      name: numbered ? ClosetScreens.text( "ticket_guest_name" , { name: ticket.family_name , number: guest } ) : ticket.family_name,
      // With a QR code and no barcode, the code goes under the name, if any.
      barcode: style === "qr" ? "" : ticket.barcode || "",
      pass: style === "qr" || ( style === "both" && site ) ? ClosetPass.code( site , ticket.barcode , ticket.number , info ) : "",
    };
  },

  // One of nobody, to try the printer or a scanner with.
  sample( values , { name = I18n.get( "closet.print_sample_name" ) , people = 1 , barcode = "0123456789" , number = 0 , info = "" } = {} ) {
    const limit = ( name ) => values[ "balance." + name ];
    return this.page( {
      clothing_per_person: limit( "general.total" ) , pants_limit: limit( "general.bottoms" ) , shoes_limit: limit( "shoes" ) , accessories_limit: limit( "accessories" ) , seasonal_limit: limit( "seasonals" ),
      family_name: values[ "ticket.name" ] === "none" ? "" : name , language: "en" , barcode: barcode , number: number,
    } , { people: people , info: info } , values );
  },

  // ---- the helper -----------------------------------------------------------

  // Its answer, or null when nothing answers: it is not installed, not
  // running, set up for another address, or the browser was told not to reach
  // it. A refusal is an Error with its code.
  async ask( path , body ) {
    let response;
    const ended = new AbortController();
    const timer = window.setTimeout( () => ended.abort() , this.WAIT_MS );
    try {
      response = await fetch( this.HELPER + path , { signal: ended.signal , credentials: "omit" , ...( body ? { method: "POST" , headers: { "Content-Type": "application/json" } , body: JSON.stringify( body ) } : {} ) } );
      const answer = await response.json();
      if ( response.ok ) return answer;
      throw Object.assign( new Error( answer.error ) , { detail: answer.detail } );
    } catch ( error ) {
      // It may have printed after all, so nothing is printed instead.
      if ( ended.signal.aborted ) throw new Error( "printer_slow" );
      if ( response ) throw error;
      return null;
    } finally {
      window.clearTimeout( timer );
    }
  },

  // What the print helper sees, or null without it: { printers, pinned },
  // each printer { name, model, default, pin }, and pinned the one the pin
  // names now, or null.
  async status( pin ) {
    return this.ask( "/status" + ( pin ? "?pin=" + encodeURIComponent( pin ) : "" ) );
  },

  // The name a printer had when it was chosen. A pin is base64url JSON
  // (cmd/client/printers.go); anything else is a name.
  pinName( pin ) {
    try {
      const held = JSON.parse( new TextDecoder().decode( Uint8Array.from( atob( pin.replaceAll( "-" , "+" ).replaceAll( "_" , "/" ) ) , ( c ) => c.charCodeAt( 0 ) ) ) );
      if ( held && typeof held.n === "string" && held.n ) return held.n;
    } catch ( error ) {
      // A name.
    }
    return pin;
  },

  // ---- printing -------------------------------------------------------------

  // tickets as the helper takes them: each QR code drawn, as a PNG in base64.
  drawn( tickets ) {
    return Promise.all( tickets.map( async ( ticket ) => ( { ...ticket , pass: ticket.pass ? ( await ClosetPass.picture( ticket.pass ) ).split( "," )[ 1 ] : "" } ) ) );
  },

  // Answers "printer" or "browser", whichever it went to. values: the settings.
  async print( tickets , values ) {
    const size = { width: values[ "printer.page_width" ] , height: values[ "printer.page_height" ] };
    const printer = values[ "printer.printer_name" ];
    if ( printer && await this.ask( "/print" , { printer: printer , speed: values[ "printer.speed" ] , ...size , tickets: await this.drawn( tickets ) } ) ) return "printer";
    await ClosetPrintPage.open( tickets , size );
    return "browser";
  },

  // Whether a visit has anything to print.
  can( id ) {
    const { desk , values } = ClosetScreens;
    const visit = desk.index.visit( id );
    return visit !== null && this.tickets( visit.data , values ).length > 0;
  },

  // A visit's tickets with the family's info as it is on file now, also when
  // the visit is an old one. A ticket without it is better than none.
  async current( { data } ) {
    const { desk , values } = ClosetScreens;
    const info = await desk.ticketInfo( data.client_id , data.ticket.barcode ).catch( () => "" );
    return this.tickets( data , values , info );
  },

  // Prints a visit's tickets, the first time or again, and says how it went.
  // The visit is saved whatever happens here. quiet: only say when it failed,
  // which leaves the offer to undo the check-in on the screen.
  async visit( id , quiet = false ) {
    const { desk , values } = ClosetScreens;
    const visit = desk.index.visit( id );
    if ( !this.can( id ) ) return;
    const tickets = await this.current( visit );
    try {
      if ( await this.print( tickets , values ) === "printer" && !quiet ) Dom.toast( ClosetScreens.count( "printed" , tickets.length ) , "ok" );
    } catch ( error ) {
      if ( ClosetScreens.desk !== desk ) return;
      const text = ClosetScreens.text( "print_failed" , { name: visit.data.name , reason: this.reason( error ) } );
      if ( !await Dom.confirm( text ) || ClosetScreens.desk !== desk ) return;
      ClosetPrintPage.open( tickets , { width: values[ "printer.page_width" ] , height: values[ "printer.page_height" ] } ).catch( ( problem ) => App.showError( Dom.worded( problem ) ) );
    }
  },

  // What went wrong, with what the computer said about it.
  reason( error ) {
    return Dom.worded( error ) + ( error.detail ? " (" + error.detail + ")" : "" );
  },

  button( id , options ) {
    return ClosetScreens.button( ClosetScreens.text( "print_again" ) , () => this.visit( id ) , { icon: "bi-printer" , write: true , ...options } );
  },

  // A link to a visit's tickets as a PDF, which the helper draws, or null
  // without one that can. A link and not a button, so that a Ctrl or Cmd click
  // opens it in a tab in the background.
  async pdfLink( id , options = {} ) {
    const { desk , values } = ClosetScreens;
    if ( !this.can( id ) ) return null;
    try {
      const tickets = await this.current( desk.index.visit( id ) );
      const made = await this.ask( "/pdf" , { speed: values[ "printer.speed" ] , width: values[ "printer.page_width" ] , height: values[ "printer.page_height" ] , tickets: await this.drawn( tickets ) } );
      return made && Dom.el( "a" , { class: "btn btn-outline-secondary" + ( options.class ? " " + options.class : "" ) , attrs: { href: this.HELPER + made.path , target: "_blank" , rel: "noopener noreferrer" } , children: [
        Dom.el( "i" , { class: "bi bi-file-earmark-pdf" , attrs: { "aria-hidden": "true" } } ) , Dom.el( "span" , { text: ClosetScreens.text( "view_pdf" ) } ),
      ] } );
    } catch ( error ) {
      // A helper from before this, until it updates itself.
      return null;
    }
  },
};
