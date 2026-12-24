// How QR codes look: the shapes, the colors and the picture in the middle.
// Admins choose on Closet Settings (the qr fields of ClosetSettings); the public
// website (site/) gets their choice from the server and loads this file too.
//
// The shapes and the room for the picture follow qr-code-styling 1.9.2 (MIT),
// which drew these codes before.
const ClosetLook = {
  // "none", "cross", "icon" (the app's own) or "picture" (one of theirs).
  CENTERS: [ "cross" , "icon" , "picture" , "none" ],
  DOTS: [ "classy-rounded" , "classy" , "extra-rounded" , "rounded" , "dots" , "square" ],
  CORNERS: [ "extra-rounded" , "square" ],
  // "match": in the shape of the dots.
  CORNER_DOTS: [ "match" , "dot" , "square" ],
  DEFAULT: { center: "cross" , picture: "" , dots: "classy-rounded" , corners: "extra-rounded" , corner_dots: "match" , color: "#913c67" , corner_color: "#913c67" },

  // The longest address of a picture. Every family's phone gets it.
  PICTURE_MAX: 60000,
  validPicture( text ) { return text === "" || ( text.length <= this.PICTURE_MAX && /^data:image\/png;base64,[A-Za-z0-9+\/]+=*$/.test( text ) ); },

  // Scanners need a color that is much darker than the white behind it.
  CONTRAST: 4,
  validColor( text ) {
    if ( !/^#[0-9a-f]{6}$/.test( text ) ) return false;
    const [ red , green , blue ] = [ 1 , 3 , 5 ].map( ( at ) => {
      const value = parseInt( text.slice( at , at + 2 ) , 16 ) / 255;
      return value <= 0.03928 ? value / 12.92 : ( ( value + 0.055 ) / 1.055 ) ** 2.4;
    } );
    return 1.05 / ( 0.2126 * red + 0.7152 * green + 0.0722 * blue + 0.05 ) >= this.CONTRAST;
  },

  // A look from anywhere, with the default for whatever is no good.
  read( raw ) {
    const given = raw && typeof raw === "object" ? raw : {};
    const good = {
      center: ( value ) => this.CENTERS.includes( value ),
      picture: ( value ) => this.validPicture( value ),
      dots: ( value ) => this.DOTS.includes( value ),
      corners: ( value ) => this.CORNERS.includes( value ),
      corner_dots: ( value ) => this.CORNER_DOTS.includes( value ),
      color: ( value ) => this.validColor( value ),
      corner_color: ( value ) => this.validColor( value ),
    };
    return Object.fromEntries( Object.entries( this.DEFAULT ).map( ( [ name , def ] ) => [ name , typeof given[ name ] === "string" && good[ name ]( given[ name ] ) ? given[ name ] : def ] ) );
  },

  // From the settings' values. A picture that is not shown is left out.
  of( values ) {
    const look = this.read( Object.fromEntries( Object.keys( this.DEFAULT ).map( ( name ) => [ name , values[ "qr." + name ] ] ) ) );
    return look.center === "picture" ? look : { ...look , picture: "" };
  },

  // ---- the picture in the middle --------------------------------------------

  // The app and the website both serve these.
  CROSS: "/img/verified.png",
  ICON: "/icon.png",

  // The look with its picture ready to draw as image, or null: a code without
  // one still scans.
  async load( look ) {
    const source = { cross: this.CROSS , icon: this.ICON , picture: look.picture }[ look.center ];
    if ( !source ) return { ...look , image: null };
    const image = new Image();
    image.src = source;
    try { await image.decode(); } catch ( error ) { return { ...look , image: null }; }
    return { ...look , image: image };
  },

  // The palest grey that a ticket prints as black (lightest in
  // cmd/client/ticket/canvas.go).
  LIGHTEST: 184,

  // look, from load, as a label printer has it: black, and nothing grey.
  // bare: without the picture.
  printed( look , bare = false ) {
    const black = { ...look , color: "#000000" , corner_color: "#000000" , image: null };
    if ( bare || !look.image ) return black;
    const { naturalWidth: wide , naturalHeight: high } = look.image;
    const canvas = document.createElement( "canvas" );
    const scale = Math.min( 1 , 512 / Math.max( wide , high ) );
    canvas.width = Math.max( 1 , Math.round( wide * scale ) );
    canvas.height = Math.max( 1 , Math.round( high * scale ) );
    const context = canvas.getContext( "2d" , { willReadFrequently: true } );
    context.fillStyle = "#ffffff";
    context.fillRect( 0 , 0 , canvas.width , canvas.height );
    context.imageSmoothingQuality = "high";
    context.drawImage( look.image , 0 , 0 , canvas.width , canvas.height );
    const dots = context.getImageData( 0 , 0 , canvas.width , canvas.height );
    for ( let at = 0; at < dots.data.length; at += 4 ) {
      const grey = 0.299 * dots.data[ at ] + 0.587 * dots.data[ at + 1 ] + 0.114 * dots.data[ at + 2 ];
      dots.data.fill( grey > this.LIGHTEST ? 255 : 0 , at , at + 3 );
    }
    context.putImageData( dots , 0 , 0 );
    return { ...black , image: canvas };
  },

  // How much of the code the picture may cover, as a share of what each level
  // of error correction can lose.
  SHARE: 0.4,
  LOSS: { M: 0.15 , Q: 0.25 },
  // The most that any one block of the code may lose, as a share of what it can
  // correct. Squares near each other can all be in the same few blocks.
  BLOCK_SHARE: 0.8,
  // The white around the picture, in squares.
  MARGIN: 0.35,

  // The squares left out for a picture, across and down: odd, to be in the exact
  // middle. aspect: its height for its width. [ 0 , 0 ] when none fits.
  hole( count , aspect , level ) {
    const most = Math.floor( this.SHARE * this.LOSS[ level ] * count * count ) , side = count - 14;
    if ( most <= 0 || !( aspect > 0 ) ) return [ 0 , 0 ];
    const odd = ( number ) => 1 + 2 * Math.ceil( ( number - 1 ) / 2 );
    let across = Math.min( Math.max( Math.floor( Math.sqrt( most / aspect ) ) , 1 ) , side );
    if ( across % 2 === 0 ) across -= 1;
    let down = odd( across * aspect );
    if ( across * down > most || down > side ) {
      down = Math.max( Math.min( down - 2 , side % 2 ? side : side - 1 ) , 1 );
      across = odd( down / aspect );
      while ( across > 1 && ( across * down > most || across > side ) ) across -= 2;
    }
    if ( across * down > most ) return [ 0 , 0 ];
    while ( this.lost( count , level , across , down ) > this.BLOCK_SHARE ) {
      if ( across === 1 && down === 1 ) return [ 0 , 0 ];
      if ( down > across * aspect && down > 1 ) down -= 2;
      else if ( across > 1 ) across -= 2;
      else down -= 2;
    }
    return [ across , down ];
  },

  // For versions 1 to 40: how many blocks a code has, and how many codewords of
  // each are for error correction (ISO/IEC 18004, table 9).
  BLOCKS: {
    M: [ 1 , 1 , 1 , 2 , 2 , 4 , 4 , 4 , 5 , 5 , 5 , 8 , 9 , 9 , 10 , 10 , 11 , 13 , 14 , 16 , 17 , 17 , 18 , 20 , 21 , 23 , 25 , 26 , 28 , 29 , 31 , 33 , 35 , 37 , 38 , 40 , 43 , 45 , 47 , 49 ],
    Q: [ 1 , 1 , 2 , 2 , 4 , 4 , 6 , 6 , 8 , 8 , 8 , 10 , 12 , 16 , 12 , 17 , 16 , 18 , 21 , 20 , 23 , 23 , 25 , 27 , 29 , 34 , 34 , 35 , 38 , 40 , 43 , 45 , 48 , 51 , 53 , 56 , 59 , 62 , 65 , 68 ],
  },
  CORRECTION: {
    M: [ 10 , 16 , 26 , 18 , 24 , 16 , 18 , 22 , 22 , 26 , 30 , 22 , 22 , 24 , 24 , 28 , 28 , 26 , 26 , 26 , 26 , 28 , 28 , 28 , 28 , 28 , 28 , 28 , 28 , 28 , 28 , 28 , 28 , 28 , 28 , 28 , 28 , 28 , 28 , 28 ],
    Q: [ 13 , 22 , 18 , 26 , 18 , 24 , 18 , 22 , 20 , 24 , 28 , 26 , 24 , 20 , 30 , 24 , 28 , 28 , 26 , 30 , 28 , 30 , 30 , 30 , 30 , 28 , 30 , 30 , 30 , 30 , 30 , 30 , 30 , 30 , 30 , 30 , 30 , 30 , 30 , 30 ],
  },

  // Which codeword each square is part of, or -1 for the marks: { of , total }.
  // of is by count * row + column.
  codewords( count ) {
    this._codewords ??= new Map();
    if ( this._codewords.has( count ) ) return this._codewords.get( count );
    const version = ( count - 17 ) / 4 , last = count - 1;
    // Where the small marks are, along both sides.
    const many = version === 1 ? 0 : Math.floor( version / 7 ) + 2;
    const step = Math.floor( ( version * 8 + many * 3 + 5 ) / ( many * 4 - 4 ) ) * 2;
    const at = Array.from( { length: many } , ( _ , each ) => ( each ? count - 7 - ( many - 1 - each ) * step : 6 ) );
    const inCorner = ( row , column ) => ( row < 9 && ( column < 9 || column > last - 8 ) ) || ( row > last - 8 && column < 9 );
    const small = ( row , column ) => at.some( ( y ) => Math.abs( row - y ) < 3 && at.some( ( x ) => Math.abs( column - x ) < 3 && !( ( y === 6 && ( x === 6 || x === count - 7 ) ) || ( x === 6 && y === count - 7 ) ) ) );
    const numbered = ( row , column ) => version >= 7 && ( ( row < 6 && column > last - 11 ) || ( column < 6 && row > last - 11 ) );
    const mark = ( row , column ) => row === 6 || column === 6 || inCorner( row , column ) || numbered( row , column ) || small( row , column );
    const of = new Int16Array( count * count ).fill( -1 );
    let bit = 0 , up = true;
    for ( let right = last; right > 0; right -= 2 ) {
      if ( right === 6 ) right -= 1;
      for ( let each = 0; each < count; each += 1 ) {
        const row = up ? last - each : each;
        [ right , right - 1 ].forEach( ( column ) => {
          if ( mark( row , column ) ) return;
          of[ count * row + column ] = Math.floor( bit / 8 );
          bit += 1;
        } );
      }
      up = !up;
    }
    const found = { of , total: Math.floor( bit / 8 ) };
    this._codewords.set( count , found );
    return found;
  },

  // How much a hole in the middle takes from the block that loses most, as a
  // share of what it can correct. Over 1 nothing reads the code.
  lost( count , level , across , down ) {
    const { of , total } = this.codewords( count );
    const version = ( count - 17 ) / 4 , blocks = this.BLOCKS[ level ][ version - 1 ] , correction = this.CORRECTION[ level ][ version - 1 ];
    // The blocks take turns. The last few hold one more than the others.
    const data = total - blocks * correction , even = Math.floor( data / blocks ) * blocks , longer = data - even;
    const block = ( word ) => ( word >= data ? ( word - data ) % blocks : word < even ? word % blocks : blocks - longer + word - even );
    const gone = new Set();
    for ( let row = ( count - down ) / 2; row < ( count + down ) / 2; row += 1 ) {
      for ( let column = ( count - across ) / 2; column < ( count + across ) / 2; column += 1 ) gone.add( of[ count * row + column ] );
    }
    const each = new Array( blocks ).fill( 0 );
    gone.forEach( ( word ) => { if ( word >= 0 && word < total ) each[ block( word ) ] += 1; } );
    return Math.max( ...each ) / Math.floor( correction / 2 );
  },

  // ---- drawing --------------------------------------------------------------

  // How round a dot's corners are: [ top left , top right , bottom right ,
  // bottom left ], in squares, from which of its neighbors are dark.
  round( shape , { left , right , top , bottom } ) {
    if ( shape === "square" ) return [ 0 , 0 , 0 , 0 ];
    if ( shape === "dots" ) return [ 0.5 , 0.5 , 0.5 , 0.5 ];
    const free = [ !left && !top , !right && !top , !right && !bottom , !left && !bottom ];
    if ( shape.startsWith( "classy" ) ) free[ 1 ] = free[ 3 ] = false;
    const alone = free.filter( Boolean ).length === 1;
    return free.map( ( each ) => ( each ? ( alone && shape.endsWith( "-rounded" ) ? 1 : 0.5 ) : 0 ) );
  },

  // Adds a square of size to the path, with corners as round answers them.
  box( context , x , y , size , [ a , b , c , d ] ) {
    context.moveTo( x + a , y );
    context.arcTo( x + size , y , x + size , y + size , b );
    context.arcTo( x + size , y + size , x , y + size , c );
    context.arcTo( x , y + size , x , y , d );
    context.arcTo( x , y , x + size , y , a );
    context.closePath();
  },

  // Draws code (vendor/qrcode.js) with its top left corner at start, each of its
  // squares dot wide. level: its error correction. look: from load.
  draw( context , code , level , look , start , dot ) {
    const count = code.getModuleCount();
    const { image } = look;
    const aspect = image ? ( image.naturalHeight || image.height ) / ( image.naturalWidth || image.width ) : 0;
    const [ across , down ] = image ? this.hole( count , aspect , level ) : [ 0 , 0 ];
    const corner = ( row , column ) => ( row < 7 && ( column < 7 || column >= count - 7 ) ) || ( row >= count - 7 && column < 7 );
    const covered = ( row , column ) => Math.abs( 2 * row + 1 - count ) < down && Math.abs( 2 * column + 1 - count ) < across;
    const dark = ( row , column ) => row >= 0 && column >= 0 && row < count && column < count && code.isDark( row , column ) && !corner( row , column ) && !covered( row , column );
    const dots = ( size , is , left , top ) => {
      for ( let row = 0; row < size; row += 1 ) {
        for ( let column = 0; column < size; column += 1 ) {
          if ( !is( row , column ) ) continue;
          const near = { left: is( row , column - 1 ) , right: is( row , column + 1 ) , top: is( row - 1 , column ) , bottom: is( row + 1 , column ) };
          this.box( context , left + column , top + row , 1 , this.round( look.dots , near ) );
        }
      }
    };
    const all = ( radius ) => [ radius , radius , radius , radius ];

    context.save();
    context.translate( start , start );
    context.scale( dot , dot );
    context.fillStyle = look.color;
    context.beginPath();
    dots( count , dark , 0 , 0 );
    context.fill();

    context.fillStyle = look.corner_color;
    const radius = look.corners === "square" ? 0 : 2.5;
    [ [ 0 , 0 ] , [ count - 7 , 0 ] , [ 0 , count - 7 ] ].forEach( ( [ left , top ] ) => {
      context.beginPath();
      this.box( context , left , top , 7 , all( radius ) );
      this.box( context , left + 1 , top + 1 , 5 , all( Math.max( radius - 1 , 0 ) ) );
      context.fill( "evenodd" );
      context.beginPath();
      const middle = look.corner_dots === "match" && look.dots === "dots" ? "dot" : look.corner_dots;
      // Nine separate dots are no corner to a scanner, so those get a circle.
      if ( middle === "match" ) dots( 3 , ( row , column ) => row >= 0 && column >= 0 && row < 3 && column < 3 , left + 2 , top + 2 );
      else this.box( context , left + 2 , top + 2 , 3 , all( middle === "dot" ? 1.5 : 0 ) );
      context.fill();
    } );

    if ( across ) {
      const scale = Math.min( ( across - 2 * this.MARGIN ) , ( down - 2 * this.MARGIN ) / aspect );
      context.imageSmoothingQuality = "high";
      context.drawImage( image , ( count - scale ) / 2 , ( count - scale * aspect ) / 2 , scale , scale * aspect );
    }
    context.restore();
  },
};
