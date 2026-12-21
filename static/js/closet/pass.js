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

  // A long one corrects fewer errors, which keeps its dots large enough to scan
  // (passLevel in cmd/client/ticket/qr.go does the same).
  level( data ) { return data.length > 64 ? "M" : "Q"; },

  // The code's squares, from vendor/qrcode.js. The details in a link are in
  // letters a QR code packs tighter, which qr-code-styling only does for a
  // whole text, so the code is worked out here.
  //
  // Never version 7: the cross covers the mark in its middle, and some scanners
  // then cannot read it (passCode in qr.go does the same).
  layout( data ) {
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
    const smallest = drawn( 0 );
    return smallest.getModuleCount() === 45 ? drawn( 8 ) : smallest;
  },

  // Every QR code here is in this one style, with the cross in the middle.
  styled( data , size , color ) {
    const code = new QRCodeStyling( {
      width: size , height: size , type: "canvas" , data: "" , image: "/img/verified.png",
      qrOptions: { errorCorrectionLevel: this.level( data ) },
      dotsOptions: { color: color , type: "classy-rounded" },
      cornersSquareOptions: { color: color , type: "extra-rounded" },
      backgroundOptions: { color: "#ffffff" },
      imageOptions: { margin: 8 },
    } );
    const best = this.layout( data );
    const paint = code._setupCanvas;
    code._setupCanvas = function () { this._qr = best; return paint.call( this ); };
    code.update( { data: data } );
    return code;
  },

  // Draws data into holder.
  paint( holder , data , size ) {
    // Twice the size it is shown at, for sharp screens.
    const code = this.styled( data , size * 2 , "#913C67" );
    const frame = Dom.el( "div" , { class: "closet-pass" , attrs: { role: "img" , "aria-label": I18n.get( "closet.pass_label" ) } } );
    frame.style.width = frame.style.height = size + "px";
    code.append( frame );
    holder.replaceChildren( frame );
  },

  // Draws the code into holder, or says why there is none. ticket: as a ticket
  // has it, which needs no website. info: for their phone, from PhoneCode.sealLink.
  draw( holder , { site , barcode , size , ticket = false , info = "" } ) {
    const data = ticket || ( site && barcode ) ? this.code( site , barcode , 0 , info , true ) : "";
    if ( data ) this.paint( holder , data , size );
    else Dom.text( holder , I18n.get( barcode ? "closet.pass_no_site" : "closet.pass_no_barcode" ) );
  },

  // The code as a picture's data: address. Black for a ticket, because the label
  // printer has nothing else.
  async picture( data , color = "#000000" ) {
    const drawn = await this.styled( data , 960 , color ).getRawData( "png" );
    return new Promise( ( resolve , reject ) => {
      const reader = new FileReader();
      reader.onload = () => resolve( reader.result );
      reader.onerror = () => reject( reader.error );
      reader.readAsDataURL( drawn );
    } );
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
