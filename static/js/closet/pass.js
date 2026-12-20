// A family's phone pass: a link to the public website with their barcode after
// the "#", which never leaves the phone. The website keeps it there and draws
// the barcode for the desk's scanner.
const ClosetPass = {
  // The link, or "" without a website (ticket.public_url) or a barcode.
  url( site , barcode ) {
    return site && barcode ? site + "/#" + encodeURIComponent( barcode ) : "";
  },

  // What a ticket's QR code holds: the link, or only the barcode without a
  // website. The desk's scanner reads either. number: the check-in's, after
  // the barcode (ClosetIndex.ticketCode takes it off again), unless the website
  // would find that too long.
  code( site , barcode , number = 0 ) {
    const numbered = barcode && number ? barcode + "-" + number : barcode;
    const held = site && numbered && numbered.length > 32 ? barcode : numbered;
    return this.url( site , held ) || held || "";
  },

  // The barcode in a scanned pass link, or "".
  barcode( text ) {
    const found = /^https?:\/\/[^\s#]+\/p?#([A-Za-z0-9-]{1,32})$/.exec( text );
    return found ? found[ 1 ] : "";
  },

  // What was typed or scanned where a barcode goes: of a pass link, what it
  // holds.
  typed( text ) {
    return this.barcode( text.trim() ) || text.trim();
  },

  // Draws the code into holder, or says why there is none. ticket: as a ticket
  // has it, which needs no website.
  draw( holder , { site , barcode , size , ticket = false } ) {
    const url = ticket ? this.code( site , barcode ) : this.url( site , barcode );
    if ( !url ) {
      Dom.text( holder , I18n.get( barcode ? "closet.pass_no_site" : "closet.pass_no_barcode" ) );
      return;
    }
    const code = new QRCodeStyling( {
      // Twice the size it is shown at, for sharp screens.
      width: size * 2 , height: size * 2 , type: "canvas" , data: url , image: "/img/verified.png",
      qrOptions: { errorCorrectionLevel: "Q" },
      dotsOptions: { color: "#913C67" , type: "classy-rounded" },
      cornersSquareOptions: { color: "#913C67" , type: "extra-rounded" },
      backgroundOptions: { color: "#ffffff" },
      imageOptions: { margin: 8 },
    } );
    const frame = Dom.el( "div" , { class: "closet-pass" , attrs: { role: "img" , "aria-label": I18n.get( "closet.pass_label" ) } } );
    frame.style.width = frame.style.height = size + "px";
    code.append( frame );
    holder.replaceChildren( frame );
  },

  // The code for a ticket: a picture's data: address, in the label printer's
  // black and white.
  async picture( url ) {
    const code = new QRCodeStyling( {
      width: 480 , height: 480 , type: "canvas" , data: url , image: "/img/verified.png",
      qrOptions: { errorCorrectionLevel: "Q" },
      dotsOptions: { color: "#000000" , type: "classy-rounded" },
      cornersSquareOptions: { color: "#000000" , type: "extra-rounded" },
      backgroundOptions: { color: "#ffffff" },
      imageOptions: { margin: 8 },
    } );
    const drawn = await code.getRawData( "png" );
    return new Promise( ( resolve , reject ) => {
      const reader = new FileReader();
      reader.onload = () => resolve( reader.result );
      reader.onerror = () => reject( reader.error );
      reader.readAsDataURL( drawn );
    } );
  },

  // A button that shows and hides the code in holder. of() answers what draw
  // takes.
  toggle( button , holder , of ) {
    button.addEventListener( "click" , () => {
      if ( holder.hidden ) {
        this.draw( holder , of() );
        Dom.show( holder , true );
        Dom.text( button , I18n.get( "closet.pass_hide" ) );
      } else {
        this.hide( button , holder );
      }
    } );
  },

  hide( button , holder ) {
    Dom.clear( holder );
    Dom.show( holder , false );
    Dom.text( button , I18n.get( "closet.pass_show" ) );
  },
};
