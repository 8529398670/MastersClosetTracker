// Reads a spreadsheet someone picked, .xlsx or .csv, in the browser: nothing
// in it is sent anywhere.
//
// It answers the sheets in order, each { name , rows }, and each row
// { number , cells }: number is the one Excel shows beside it, and cells are
// text and numbers by column, "" where there is nothing. A date Excel made is
// a number, which whoever knows the column turns into one (day, time).

const SheetReader = {
  // The most a file may hold once unpacked, so that a broken or hostile one
  // cannot fill the memory.
  MOST: 300 * 1024 * 1024,
  // Cells further right than this are nobody's.
  COLUMNS: 200,

  fail( code ) {
    return Object.assign( new Error( code ) , { code: code } );
  },

  // name: the file's, which is the only name a .csv's sheet has.
  async read( bytes , name = "" ) {
    const starts = ( ...first ) => first.every( ( byte , at ) => bytes[ at ] === byte );
    // An .xls, and an .xlsx with a password on it.
    if ( starts( 0xD0 , 0xCF , 0x11 , 0xE0 ) ) throw this.fail( "sheet_old" );
    if ( starts( 0x50 , 0x4B ) ) return this.workbook( bytes );
    const text = this.decode( bytes );
    if ( text.includes( "\u0000" ) || text.trim() === "" ) throw this.fail( "sheet_unknown" );
    return [ { name: name.replace( /\.[^.]*$/ , "" ) , rows: this.csv( text ) } ];
  },

  // ---- .csv -----------------------------------------------------------------

  // Excel writes a .csv in the laptop's old character set unless told not to.
  decode( bytes ) {
    if ( bytes[ 0 ] === 0xFF && bytes[ 1 ] === 0xFE ) return new TextDecoder( "utf-16le" ).decode( bytes );
    try {
      return new TextDecoder( "utf-8" , { fatal: true } ).decode( bytes );
    } catch ( error ) {
      return new TextDecoder( "windows-1252" ).decode( bytes );
    }
  },

  csv( text ) {
    const first = text.split( /\r\n?|\n/ , 1 )[ 0 ];
    const count = ( mark ) => first.split( mark ).length;
    const between = [ "," , ";" , "\t" ].reduce( ( best , mark ) => ( count( mark ) > count( best ) ? mark : best ) );
    const rows = [];
    let cells = [] , cell = "" , quoted = false;
    const endRow = () => {
      cells.push( cell );
      cell = "";
      rows.push( { number: rows.length + 1 , cells: cells.slice( 0 , this.COLUMNS ) } );
      cells = [];
    };
    for ( let at = 0; at < text.length; at++ ) {
      const letter = text[ at ];
      if ( quoted ) {
        if ( letter !== '"' ) cell += letter;
        else if ( text[ at + 1 ] === '"' ) { cell += '"'; at += 1; }
        else quoted = false;
      } else if ( letter === '"' && cell === "" ) quoted = true;
      else if ( letter === between ) { cells.push( cell ); cell = ""; }
      else if ( letter === "\n" || letter === "\r" ) {
        if ( letter === "\r" && text[ at + 1 ] === "\n" ) at += 1;
        endRow();
      } else cell += letter;
    }
    if ( quoted ) throw this.fail( "sheet_damaged" );
    if ( cell !== "" || cells.length ) endRow();
    return rows;
  },

  // ---- .xlsx ----------------------------------------------------------------

  async workbook( bytes ) {
    const files = this.unzip( bytes );
    const used = { size: 0 };
    const open = async ( path ) => {
      const file = files.get( path );
      return file ? new TextDecoder().decode( await this.unpack( bytes , file , used ) ) : null;
    };
    // Where a part's links lead: id -> { path , type }.
    const links = async ( path ) => {
      const at = path.lastIndexOf( "/" ) + 1;
      const found = new Map();
      this.walk( await open( path.slice( 0 , at ) + "_rels/" + path.slice( at ) + ".rels" ) || "" , { open: ( name , attrs ) => {
        if ( name !== "Relationship" || !attrs.Target ) return;
        const target = attrs.Target.startsWith( "/" ) ? attrs.Target.slice( 1 ) : path.slice( 0 , at ) + attrs.Target;
        found.set( attrs.Id , { path: this.plain( target ) , type: ( attrs.Type || "" ).split( "/" ).pop() } );
      } } );
      return found;
    };
    const main = Array.from( ( await links( "" ) ).values() ).find( ( link ) => link.type === "officeDocument" );
    const book = main && await open( main.path );
    // Some other kind of zip.
    if ( !book ) throw this.fail( "sheet_unknown" );
    const listed = [];
    this.walk( book , { open: ( name , attrs ) => {
      if ( name === "sheet" ) listed.push( { name: attrs.name || "" , id: attrs[ "r:id" ] || Object.entries( attrs ).filter( ( [ key ] ) => key.endsWith( ":id" ) ).map( ( [ , id ] ) => id )[ 0 ] } );
      // Counted from 1904, as old Macs did: every date would be four years off.
      if ( name === "workbookPr" && [ "1" , "true" ].includes( attrs.date1904 ) ) throw this.fail( "sheet_dates" );
    } } );
    const places = await links( main.path );
    const strings = Array.from( places.values() ).find( ( link ) => link.type === "sharedStrings" );
    const shared = strings ? this.strings( await open( strings.path ) || "" ) : [];
    const sheets = [];
    for ( const { name , id } of listed ) {
      const place = places.get( id );
      // A chart on a sheet of its own has no rows.
      if ( !place || place.type !== "worksheet" ) continue;
      const text = await open( place.path );
      if ( text === null ) throw this.fail( "sheet_damaged" );
      sheets.push( { name: name , rows: this.rows( text , shared ) } );
    }
    if ( !sheets.length ) throw this.fail( "sheet_unknown" );
    return sheets;
  },

  // "xl/../xl/a.xml" is "xl/a.xml".
  plain( path ) {
    const parts = [];
    path.split( "/" ).forEach( ( part ) => {
      if ( part === ".." ) parts.pop();
      else if ( part !== "" && part !== "." ) parts.push( part );
    } );
    return parts.join( "/" );
  },

  // Every text of the workbook, which cells name by its place.
  strings( xml ) {
    const found = [];
    let text = null , reading = false , hidden = 0;
    this.walk( xml , {
      open: ( name , _ , empty ) => {
        if ( name === "si" ) text = "";
        // How to pronounce it, in Japanese: not part of the text.
        if ( name === "rPh" && !empty ) hidden += 1;
        if ( name === "t" ) reading = !empty && !hidden;
        if ( name === "si" && empty ) found.push( "" );
      },
      close: ( name ) => {
        if ( name === "t" ) reading = false;
        if ( name === "rPh" ) hidden -= 1;
        if ( name === "si" ) found.push( text );
      },
      text: ( part ) => { if ( reading ) text += part; },
    } );
    return found;
  },

  rows( xml , shared ) {
    const rows = [];
    let row = null , cell = null , reading = false , hidden = 0;
    const done = () => {
      if ( !row || !cell || cell.column >= this.COLUMNS ) return;
      while ( row.cells.length < cell.column ) row.cells.push( "" );
      row.cells[ cell.column ] = this.value( cell , shared );
    };
    this.walk( xml , {
      open: ( name , attrs , empty ) => {
        if ( name === "row" ) {
          row = { number: Number( attrs.r ) || ( rows.length ? rows[ rows.length - 1 ].number + 1 : 1 ) , cells: [] };
          rows.push( row );
        }
        if ( name === "c" && row ) {
          const letters = /^[A-Z]+/.exec( attrs.r || "" );
          cell = { type: attrs.t || "n" , text: "" , column: letters ? Array.from( letters[ 0 ] ).reduce( ( sum , letter ) => sum * 26 + letter.charCodeAt( 0 ) - 64 , 0 ) - 1 : row.cells.length };
          if ( empty ) cell = null;
        }
        if ( name === "rPh" && !empty ) hidden += 1;
        if ( name === "v" || name === "t" ) reading = !empty && !hidden;
      },
      close: ( name ) => {
        if ( name === "v" || name === "t" ) reading = false;
        if ( name === "rPh" ) hidden -= 1;
        if ( name === "c" ) { done(); cell = null; }
      },
      text: ( part ) => { if ( reading && cell ) cell.text += part; },
    } );
    return rows;
  },

  value( { type , text } , shared ) {
    if ( type === "s" ) {
      if ( shared[ Number( text ) ] === undefined ) throw this.fail( "sheet_damaged" );
      return shared[ Number( text ) ];
    }
    if ( type === "b" ) return text === "1" ? "yes" : "no";
    if ( type !== "n" || text === "" ) return text;
    const number = Number( text );
    return Number.isFinite( number ) ? number : text;
  },

  // Calls on.open( name , attributes , empty ), on.close( name ) and
  // on.text( text ) for what is in some XML, names without their prefix. It is
  // enough for a spreadsheet, and works where there is no page.
  walk( xml , on ) {
    const part = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<(\/?)((?:"[^"]*"|'[^']*'|[^'">])*)>|([^<]+)/g;
    for ( const [ , raw , slash , tag , text ] of xml.matchAll( part ) ) {
      if ( raw !== undefined || text !== undefined ) {
        if ( on.text ) on.text( raw === undefined ? this.unescape( text ) : raw );
        continue;
      }
      if ( !tag || tag[ 0 ] === "!" ) continue;
      const name = /^[^\s\/]+/.exec( tag )[ 0 ].split( ":" ).pop();
      if ( slash ) {
        if ( on.close ) on.close( name );
        continue;
      }
      const attrs = {};
      for ( const [ , key , , one , two ] of tag.matchAll( /([^\s=\/]+)\s*=\s*("([^"]*)"|'([^']*)')/g ) ) attrs[ key ] = this.unescape( one === undefined ? two : one );
      if ( on.open ) on.open( name , attrs , tag.endsWith( "/" ) );
    }
  },

  unescape( text ) {
    if ( !text.includes( "&" ) ) return text;
    const names = { amp: "&" , lt: "<" , gt: ">" , quot: '"' , apos: "'" };
    return text.replace( /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi , ( whole , hex , number , name ) => {
      if ( name ) return names[ name.toLowerCase() ];
      const code = hex ? parseInt( hex , 16 ) : Number( number );
      return code <= 0x10FFFF ? String.fromCodePoint( code ) : whole;
    } );
  },

  // ---- the zip it comes in --------------------------------------------------

  // Its files by name, from the list at its end: { at , method , sum , size ,
  // full }.
  unzip( bytes ) {
    const view = new DataView( bytes.buffer , bytes.byteOffset , bytes.byteLength );
    const files = new Map();
    try {
      let end = bytes.length - 22;
      // A comment of up to 64 KB may follow the last record.
      while ( view.getUint32( end , true ) !== 0x06054B50 ) {
        end -= 1;
        if ( end < bytes.length - 65557 ) throw this.fail( "sheet_damaged" );
      }
      let at = view.getUint32( end + 16 , true );
      for ( let left = view.getUint16( end + 10 , true ); left > 0; left-- ) {
        if ( view.getUint32( at , true ) !== 0x02014B50 ) throw this.fail( "sheet_damaged" );
        const [ name , more , comment ] = [ 28 , 30 , 32 ].map( ( place ) => view.getUint16( at + place , true ) );
        const path = new TextDecoder().decode( bytes.subarray( at + 46 , at + 46 + name ) );
        files.set( path , { method: view.getUint16( at + 10 , true ) , sum: view.getUint32( at + 16 , true ) , size: view.getUint32( at + 20 , true ) , full: view.getUint32( at + 24 , true ) , at: view.getUint32( at + 42 , true ) } );
        at += 46 + name + more + comment;
      }
    } catch ( error ) {
      // Cut off somewhere: it reads past the end.
      throw error.code ? error : this.fail( "sheet_damaged" );
    }
    return files;
  },

  // used: { size } so far, for the whole file.
  async unpack( bytes , file , used ) {
    const view = new DataView( bytes.buffer , bytes.byteOffset , bytes.byteLength );
    let whole;
    try {
      const start = file.at + 30 + view.getUint16( file.at + 26 , true ) + view.getUint16( file.at + 28 , true );
      const packed = bytes.subarray( start , start + file.size );
      if ( packed.length !== file.size || ![ 0 , 8 ].includes( file.method ) ) throw this.fail( "sheet_damaged" );
      whole = file.method === 0 ? packed : await this.inflate( packed , this.MOST - used.size );
    } catch ( error ) {
      throw error.code && typeof error.code === "string" && error.code.startsWith( "sheet_" ) ? error : this.fail( "sheet_damaged" );
    }
    used.size += whole.length;
    if ( used.size > this.MOST ) throw this.fail( "sheet_large" );
    if ( whole.length !== file.full || ClosetExport.crc( whole ) !== file.sum ) throw this.fail( "sheet_damaged" );
    return whole;
  },

  async inflate( bytes , most ) {
    const reader = new Blob( [ bytes ] ).stream().pipeThrough( new DecompressionStream( "deflate-raw" ) ).getReader();
    const parts = [];
    let size = 0;
    for ( ;; ) {
      const { done , value } = await reader.read();
      if ( done ) break;
      size += value.length;
      if ( size > most ) {
        reader.cancel().catch( () => {} );
        throw this.fail( "sheet_large" );
      }
      parts.push( value );
    }
    const whole = new Uint8Array( size );
    let at = 0;
    parts.forEach( ( part ) => { whole.set( part , at ); at += part.length; } );
    return whole;
  },

  // ---- dates and times as people and Excel write them ------------------------

  // A cell as a day, "2026-06-27", or "".
  day( cell ) {
    // Excel counts days from the end of 1899.
    if ( typeof cell === "number" ) return cell >= 1 && cell < 2958466 ? new Date( Date.UTC( 1899 , 11 , 30 ) + Math.floor( cell ) * ClosetDays.DAY ).toISOString().slice( 0 , 10 ) : "";
    const text = cell.trim();
    const day = ClosetDays.parse( text );
    if ( day ) return day;
    const found = /^(\d{1,2})[\/-](\d{1,2})[\/-](\d{4})$/.exec( text );
    return found ? ClosetDays.parse( found[ 3 ] + "-" + found[ 1 ].padStart( 2 , "0" ) + "-" + found[ 2 ].padStart( 2 , "0" ) ) : "";
  },

  // A cell as a time of day, "15:04:05", or "".
  time( cell ) {
    if ( typeof cell === "number" ) {
      const seconds = Math.round( ( cell - Math.floor( cell ) ) * 24 * 3600 ) % ( 24 * 3600 );
      return cell < 0 ? "" : [ Math.floor( seconds / 3600 ) , Math.floor( seconds / 60 ) % 60 , seconds % 60 ].map( ( part ) => ClosetDays.two( part ) ).join( ":" );
    }
    const found = /^(\d{1,2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?\s*(?:([ap])\.?m\.?)?$/i.exec( cell.trim() );
    if ( !found ) return "";
    const [ , hour , minute , second = "00" , half ] = found;
    if ( Number( minute ) > 59 || Number( second ) > 59 || Number( hour ) > ( half ? 12 : 23 ) || ( half && hour === "0" ) ) return "";
    const full = half ? Number( hour ) % 12 + ( half.toLowerCase() === "p" ? 12 : 0 ) : Number( hour );
    return ClosetDays.two( full ) + ":" + minute + ":" + second;
  },
};
