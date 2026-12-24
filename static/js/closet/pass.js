// A family's phone pass: a link to the public website with their barcode after
// the "#", which no browser sends to a server. The website's pages keep it on
// the phone and draw the barcode for the desk's scanner. The website (site/)
// loads this file too.
const ClosetPass = {
  // The link, or "" without a website (ticket.public_url) or a barcode.
  url( site , barcode ) {
    return site && barcode ? site + "/#" + encodeURIComponent( barcode ) : "";
  },

  // What a ticket's QR code holds: the link, or only the barcode without a
  // website. The desk's scanner reads either. number: the check-in's, after
  // the barcode (ClosetIndex.ticketCode takes it off again), unless the website
  // would find that too long. info: the family's details, from
  // PhoneCode.sealTicket, or with send from PhoneCode.sealLink. An address in
  // capitals makes a smaller QR code with it. Or info is { link }, a family's
  // secret (PhoneCode.linkSecret), and the code is that link alone.
  code( site , barcode , number = 0 , info = "" , send = false ) {
    if ( site && info !== "" && typeof info === "object" ) return site.toUpperCase() + "/#." + info.link + ( number ? "-" + number : "" );
    const numbered = barcode && number ? barcode + "-" + number : barcode;
    const held = site && numbered && numbered.length > 32 ? barcode : numbered;
    const link = this.url( site , held );
    return link && info ? link.replace( site , site.toUpperCase() ) + ( send ? "/" : "." ) + info : link || held || "";
  },

  // The barcode in a scanned pass link, or "".
  barcode( text ) {
    const found = /^https?:\/\/[^\s#]+\/#([A-Za-z0-9-]{1,32})(?:[./][A-Z2-7]+)?$/i.exec( text );
    return found ? found[ 1 ] : "";
  },

  // A ticket's link: { secret , number }, or null. number is 0 without one.
  secret( text ) {
    const [ , secret , number ] = /^https?:\/\/[^\s#]+\/#\.([A-Z2-7]{26})(?:-([1-9]\d{0,5}))?$/i.exec( text ) || [];
    return secret ? { secret: secret.toUpperCase() , number: Number( number || 0 ) } : null;
  },

  // What was typed or scanned where a barcode goes: of a pass link, what it
  // holds.
  typed( text ) {
    return this.barcode( text.trim() ) || text.trim();
  },

  // ---- the QR code ----------------------------------------------------------

  // A long one corrects fewer errors, which keeps its dots large enough to scan.
  level( data ) { return data.length > 64 ? "M" : "Q"; },

  // Versions 7 to 13 and 21 to 27 have a mark for scanners in the very middle,
  // where a picture would cover it.
  marked( version ) { return ( version >= 7 && version <= 13 ) || ( version >= 21 && version <= 27 ); },

  // The code's squares, from vendor/qrcode.js. The details in a link are in
  // letters a QR code packs tighter, which it only does for a whole text, so the
  // parts are told apart here.
  //
  // The app's icon can cover that mark, but not in version 7, which some scanners
  // then cannot read. With another picture the next version without a mark is used.
  // small: never that much larger, as for a ticket.
  layout( data , { center } = this.look || ClosetLook.DEFAULT , small = false ) {
    const [ , address , barcode , info ] = /^([^#a-z]+)(#[^./]+)([./][A-Z2-7]+)$/.exec( data ) || [];
    const whole = /^\d+$/.test( data ) ? "Numeric" : /^[0-9A-Z $%*+\-.\/:]+$/.test( data ) ? "Alphanumeric" : "Byte";
    const [ , front , secret ] = /^([^#a-z]+)#(\.[A-Z2-7]{26}(?:-\d+)?)$/.exec( data ) || [];
    const parts = secret ? [ [ front , "Alphanumeric" ] , [ "#" , "Byte" ] , [ secret , "Alphanumeric" ] ] : info ? [ [ address , "Alphanumeric" ] , [ barcode , "Byte" ] , [ info , "Alphanumeric" ] ] : [ [ data , whole ] ];
    const drawn = ( version ) => {
      const made = qrcode( version , this.level( data ) );
      parts.forEach( ( [ text , mode ] ) => made.addData( text , mode ) );
      made.make();
      return made;
    };
    const smallest = drawn( 0 ) , version = this.version( smallest );
    if ( center === "icon" ) return version === 7 ? drawn( 8 ) : smallest;
    if ( center === "none" || small || !this.marked( version ) ) return smallest;
    return drawn( version < 14 ? 14 : 28 );
  },
  version( made ) { return ( made.getModuleCount() - 17 ) / 4; },

  // The look of every code here, from ClosetLook.load, and when it is there:
  // await ready before drawing.
  look: null,
  ready: Promise.resolve(),
  using: "",

  // look: from ClosetLook.of or read. Answers when it is ready.
  use( look ) {
    const using = JSON.stringify( look );
    if ( using === this.using ) return this.ready;
    this.using = using;
    this.ready = ClosetLook.load( look ).then( ( loaded ) => { if ( this.using === using ) this.look = loaded; } );
    return this.ready;
  },

  // Draws made, which layout answered for data, on a canvas of at most size
  // dots with a white edge of quiet squares.
  sheet( made , data , size , look , quiet ) {
    const across = made.getModuleCount() + 2 * quiet;
    const canvas = Dom.el( "canvas" );
    const dot = Math.max( Math.floor( size / across ) , 1 );
    canvas.width = canvas.height = dot * across;
    // Drawn without the graphics card, which can answer another canvas's dots
    // when a busy browser reads one back.
    const context = canvas.getContext( "2d" , { willReadFrequently: true } );
    context.fillStyle = "#ffffff";
    context.fillRect( 0 , 0 , canvas.width , canvas.height );
    ClosetLook.draw( context , made , this.level( data ) , look , quiet * dot , dot );
    return canvas;
  },

  canvas( data , size , look = this.look || ClosetLook.DEFAULT ) {
    return this.sheet( this.layout( data , look ) , data , size , look , 4 );
  },

  // Draws data into holder.
  paint( holder , data , size , look ) {
    // Three times the size it is shown at, for sharp screens.
    const frame = Dom.el( "div" , { class: "closet-pass" , attrs: { role: "img" , "aria-label": I18n.get( "closet.pass_label" ) } , children: [ this.canvas( data , size * 3 , look ) ] } );
    frame.style.width = frame.style.height = size + "px";
    holder.replaceChildren( frame );
  },

  // Draws the code into holder, or says why there is none. ticket: as a ticket
  // has it, which needs no website. info: for their phone, from PhoneCode.sealLink.
  draw( holder , { site , barcode , size , ticket = false , info = "" } ) {
    const data = ticket || ( site && barcode ) ? this.code( site , barcode , 0 , info , true ) : "";
    if ( data ) this.paint( holder , data , size );
    else Dom.text( holder , I18n.get( barcode ? "closet.pass_no_site" : "closet.pass_no_barcode" ) );
  },

  // The code as a ticket has it, as a PNG's data: address: black, in this look,
  // and without a white edge, which the ticket's paper is. A picture that would
  // cover a mark (marked) is left out: a larger code has dots too small to print.
  async picture( data , look = null ) {
    if ( !look ) await this.ready;
    const use = look || this.look || ClosetLook.DEFAULT;
    const made = this.layout( data , use , true );
    const bare = use.center !== "icon" && this.marked( this.version( made ) );
    return this.sheet( made , data , 960 , ClosetLook.printed( use , bare ) , 0 ).toDataURL( "image/png" );
  },

  // How long a code with details anyone can read stays on the screen.
  SHOWN_MS: 60 * 1000,

  // A button that shows and hides the code in holder. of() answers what draw
  // takes, or a promise of it.
  toggle( button , holder , of ) {
    button.addEventListener( "click" , async () => {
      if ( !holder.hidden ) return this.hide( button , holder );
      // Another family may be on the screen by the time it is ready.
      const asked = {};
      holder._asked = asked;
      const found = await of();
      await this.ready;
      if ( holder._asked !== asked ) return;
      this.draw( holder , found );
      if ( found.info ) {
        holder.prepend( Dom.el( "p" , { class: "small" , text: I18n.get( "closet.send_body" ) } ) );
        holder._timer = window.setTimeout( () => this.hide( button , holder ) , this.SHOWN_MS );
      }
      Dom.show( holder , true );
      Dom.text( button , I18n.get( "closet.pass_hide" ) );
    } );
  },

  hide( button , holder ) {
    holder._asked = null;
    window.clearTimeout( holder._timer );
    Dom.clear( holder );
    Dom.show( holder , false );
    Dom.text( button , I18n.get( "closet.pass_show" ) );
  },
};
