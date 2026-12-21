// The ticket without the print helper: the browser's own print window, with
// pages drawn here. The same layout as cmd/client/ticket/ticket.go: change
// both together.
const ClosetPrintPage = {
  // Points, 72 to an inch, on a 4x6 inch ticket. Another page size scales it.
  INCH: 72,
  FONT: "'Comic Neue', 'Noto Sans', system-ui, sans-serif",

  // Code 128, as cmd/client/ticket/barcode.go draws it. Each entry is one
  // symbol: the widths of its bars and the gaps between them, in turn.
  CODE: `
    212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 112232 122132 122231 113222 123122 123221
    223211 221132 221231 213212 223112 312131 311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321
    112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 313121 211331 231131 213113 213311 213131
    311123 311321 331121 312113 312311 332111 314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114
    122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 124112 124211 411212 421112 421211 212141
    214121 412121 111143 111341 131141 114113 114311 411113 411311 113141 114131 311141 411131 211412 211214 211232
  `.trim().split( /\s+/ ),
  B: 104,
  C: 105,
  STOP: "2331112",

  // The widths of bars and gaps in turn, starting with a bar.
  barcode( number ) {
    const pairs = number.length % 2 === 0 && /^\d+$/.test( number );
    if ( !/^[ -~]+$/.test( number ) ) throw new Error( "printer_invalid" );
    const start = pairs ? this.C : this.B;
    const values = pairs ? number.match( /../g ).map( Number ) : Array.from( number , ( letter ) => letter.charCodeAt( 0 ) - 32 );
    const check = values.reduce( ( sum , value , at ) => sum + value * ( at + 1 ) , start ) % 103;
    return [ start , ...values , check ].map( ( value ) => this.CODE[ value ] ).join( "" ) + this.STOP;
  },

  // The same as a path one unit to a module across and ten down, and how many
  // modules that is.
  bars( number ) {
    let at = 0 , path = "";
    Array.from( this.barcode( number ) , Number ).forEach( ( wide , index ) => {
      if ( index % 2 === 0 ) path += "M" + at + " 0h" + wide + "v10h" + -wide + "z";
      at += wide;
    } );
    return { path: path , across: at };
  },

  // Opens the print window with tickets on it, as ClosetPrinter.tickets makes
  // them.
  open( tickets , { width , height } ) {
    return this.show( async ( sheet ) => {
      for ( const ticket of tickets ) await this.page( sheet , ticket , width , height );
    } , width + "in " + height + "in" , "0" );
  },

  // Opens the print window with what fill puts on the sheet. Done once the
  // window is closed: the browser does not say whether anything was printed.
  // paper and margin: as CSS's @page has them.
  async show( fill , paper , margin ) {
    this.close();
    const sheet = Dom.el( "div" , { class: "closet-print" , attrs: { "aria-hidden": "true" } } );
    this.sheet = sheet;
    document.body.append( sheet );
    try {
      await fill( sheet );
      // The closet locked meanwhile.
      if ( this.sheet !== sheet ) return;
      const size = new CSSStyleSheet();
      size.replaceSync( "@page { size: " + paper + "; margin: " + margin + "; }" );
      this.size = size;
      document.adoptedStyleSheets = [ ...document.adoptedStyleSheets , size ];
      document.body.classList.add( "closet-printing" );
      await new Promise( ( resolve ) => {
        window.addEventListener( "afterprint" , resolve , { once: true } );
        window.print();
      } );
    } finally {
      if ( this.sheet === sheet ) this.close();
    }
  },

  close() {
    if ( this.sheet ) this.sheet.remove();
    this.sheet = null;
    document.adoptedStyleSheets = document.adoptedStyleSheets.filter( ( each ) => each !== this.size );
    document.body.classList.remove( "closet-printing" );
  },

  node( name , attrs , text ) {
    const made = document.createElementNS( "http://www.w3.org/2000/svg" , name );
    Object.entries( attrs ).forEach( ( [ key , value ] ) => made.setAttribute( key , value ) );
    if ( text !== undefined ) made.textContent = text;
    return made;
  },

  async page( sheet , ticket , width , height ) {
    const { INCH } = this;
    const svg = this.node( "svg" , { viewBox: "0 0 " + 4 * INCH + " " + 6 * INCH , "font-family": this.FONT } );
    svg.style.width = width + "in";
    svg.style.height = height + "in";
    sheet.append( svg );
    const picture = ( href , x , y , wide , high ) => new Promise( ( resolve , reject ) => {
      const image = this.node( "image" , { x: x * INCH , y: y * INCH , width: wide * INCH , height: high * INCH , preserveAspectRatio: "xMidYMin meet" } );
      image.addEventListener( "load" , resolve );
      image.addEventListener( "error" , () => reject( new Error( "printer_page" ) ) );
      image.setAttribute( "href" , href );
      svg.append( image );
    } );
    // Text at a baseline, smaller until it fits max inches.
    const line = ( text , x , y , anchor , rtl ) => {
      const made = this.node( "text" , { x: x * INCH , y: y * INCH , "text-anchor": anchor , direction: rtl ? "rtl" : "ltr" } , text );
      svg.append( made );
      return made;
    };
    const fit = ( made , size , smallest , max ) => {
      const wide = ( at ) => {
        made.setAttribute( "font-size" , at );
        return made.getComputedTextLength() / INCH;
      };
      while ( size > smallest && wide( size ) > max ) size -= 0.5;
      const left = wide( size );
      return left > max ? size * max / left : size;
    };
    const centered = ( text , size , smallest , y , x = 2 , max = 3.5 , rtl = ticket.rtl ) => {
      const made = line( text , x , y , "middle" , rtl );
      made.setAttribute( "font-size" , fit( made , size , smallest , max ) );
    };

    const top = ticket.guest ? 0.25 : 0;
    const block = top + ( ticket.guests ? 0.3 : 0 );
    if ( ticket.guest ) centered( ticket.guest , 18 , 11 , 1.45 + top );
    centered( ticket.family , 20 , 12 , 1.8 + top );
    centered( ticket.total , 16 , 9 , 2.1 + top );
    if ( ticket.guests ) centered( ticket.guests , 16 , 9 , 2.4 + top );

    // What each person may take: all in the largest size that fits every line.
    const each = [ { text: ticket.each , indent: 0.19 } , ...ticket.items.map( ( item ) => ( { text: item.text , indent: item.inner ? 0.69 : 0.44 } ) ) ].map( ( { text , indent } , at ) => ( {
      indent: indent , made: line( text , ticket.rtl ? 4 - indent : indent , 2.5 + block + 0.3 * at , "start" , ticket.rtl ),
    } ) );
    const size = Math.min( ...each.map( ( { made , indent } ) => fit( made , 12 , 8 , 3.75 - indent ) ) );
    each.forEach( ( { made } ) => made.setAttribute( "font-size" , size ) );

    // The name over the barcode. With a QR code too, that is on the left and
    // these on the right. Only a QR code goes under the name, and is larger
    // without one.
    const alone = ticket.pass && !ticket.barcode;
    const [ x , max , name_y , code_y ] = alone ? [ 2 , 3.5 , 4.6 ] : ticket.pass ? [ 2.725 , 2.05 , 5.1 , 5.25 ] : [ 2 , 3.5 , 5.4 , 5.5 ];
    const [ pass_x , pass_y ] = alone ? ticket.name ? [ 1.4 , 4.68 ] : [ 1.3 , 4.45 ] : [ 0.3 , 4.6 ];
    const pass_size = alone && !ticket.name ? 1.4 : 1.2;
    centered( ticket.name , 16 , 8 , name_y , x , max , false );
    if ( ticket.barcode ) {
      const { path , across } = this.bars( ticket.barcode );
      svg.append( this.node( "path" , { d: path , transform: "translate( " + ( x - 0.75 ) * INCH + " " + code_y * INCH + " ) scale( " + 1.5 * INCH / across + " " + 0.04 * INCH + " )" } ) );
    }
    await Promise.all( [
      picture( "/img/logo.png" , 0.5 , 0.1 , 3 , 1.29 ),
      ...( ticket.pass ? [ ClosetPass.picture( ticket.pass ).then( ( href ) => picture( href , pass_x , pass_y , pass_size , pass_size ) ) ] : [] ),
    ] );
  },
};
