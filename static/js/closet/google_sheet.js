// Sends each collection day's check-ins to a Google Sheet, one tab a day,
// through the Apps Script in /google_sheet.txt that the sheet's owner deploys
// as a web app. Its link and secret are a sealed closet setting
// (ClosetDesk.GOOGLE_SHEET), so the server never sees them. What this laptop
// last sent is kept on the laptop, so a day goes again only once it changed.
const ClosetGoogleSheet = {
  // What the script's "connect" prints: the web app's link, # and its secret.
  PATTERN: /^(https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec)#([A-Za-z0-9]{32,128})$/,
  SENT: "closet-google-sheet-sent",

  // { url , secret }, or null when the text is not what "connect" prints.
  parse( text ) {
    const found = this.PATTERN.exec( ClosetText.trim( text ) );
    return found ? { url: found[ 1 ] , secret: found[ 2 ] } : null;
  },

  // tab: { day , name , rows }. Plain text, so the browser sends it without
  // asking first, which Apps Script would not answer.
  async send( target , tab ) {
    let answer , result = null;
    try {
      answer = await fetch( target.url , {
        method: "POST",
        headers: { "Content-Type": "text/plain;charset=utf-8" },
        body: JSON.stringify( { secret: target.secret , ...tab } ),
        credentials: "omit",
        redirect: "follow",
      } );
      result = await answer.json();
    } catch ( error ) {
      throw ClosetRules.fail( "closet_google_sheet_unreachable" );
    }
    if ( !answer.ok || !result || !result.ok ) throw ClosetRules.fail( result && result.error === "secret" ? "closet_google_sheet_secret" : "closet_google_sheet_failed" );
  },

  // A short fingerprint of a tab, to tell whether it changed.
  async mark( tab ) {
    const bytes = new TextEncoder().encode( JSON.stringify( [ tab.name , tab.rows ] ) );
    const digest = new Uint8Array( await crypto.subtle.digest( "SHA-256" , bytes ) );
    return Array.from( digest.slice( 0 , 12 ) , ( byte ) => byte.toString( 16 ).padStart( 2 , "0" ) ).join( "" );
  },

  // { url , days: { day: mark } } of what this laptop sent, to this sheet only.
  sent( kept , url ) {
    let held = null;
    try { held = JSON.parse( kept.getItem( this.SENT ) ); } catch ( error ) { held = null; }
    return held && held.url === url && held.days ? held : { url: url , days: {} };
  },

  keep( kept , held ) {
    kept.setItem( this.SENT , JSON.stringify( held ) );
  },
};
