// The first page: this family's code, and the calendar under it.
const Home = {
  async start() {
    await Phone.start();
    const taken = await Phone.take();
    if ( taken === false ) Phone.notice( "bad_link" );
    Dom.get( "tab-qr" ).addEventListener( "click" , () => this.show( "qr" ) );
    Dom.get( "tab-barcode" ).addEventListener( "click" , () => this.show( "barcode" ) );
    Dom.onPress( Dom.get( "save-picture" ) , () => this.save() );
    Dom.onPress( Dom.get( "forget" ) , () => {
      if ( !window.confirm( Phone.text( "forget_confirm" ) ) ) return;
      Phone.forget();
      this.paint();
    } );
    await ClosetPass.use( Phone.look() );
    this.paint();
    Phone.askLook().then( async ( look ) => {
      if ( JSON.stringify( look ) === ClosetPass.using ) return;
      await ClosetPass.use( look );
      this.paint();
    } );
    const found = await Phone.load();
    if ( Phone.get( "link" ) ) this.paint();
    if ( found === "gone" ) Phone.notice( "link_gone" );
    if ( found === "offline" && !Phone.read( "known" ) ) Phone.notice( "link_offline" );
    Phone.keep();
    // Another link opened in this tab changes only what is after the "#".
    window.addEventListener( "hashchange" , () => window.location.reload() );
  },

  paint() {
    const pass = Phone.get( "pass" ) , code = Phone.get( "code" ) , link = Phone.get( "link" );
    this.pass = pass;
    // With changes waiting, the code holds the barcode too. Otherwise it is the
    // ticket's, without the number of that check-in.
    const ticket = Phone.get( "ticket" );
    this.data = link ? ClosetPass.code( window.location.origin , pass , 0 , { link: link } ) : code || ( pass && ticket ? ClosetPass.code( window.location.origin , pass , 0 , ticket ) : pass );
    Dom.show( Dom.get( "mine" ) , this.data !== "" );
    Dom.show( Dom.get( "nothing" ) , this.data === "" );
    Dom.show( Dom.get( "sign-up" ) , Phone.key !== "" );
    if ( !this.data ) return;
    Dom.text( Dom.get( "mine-title" ) , Phone.text( pass || link ? "my_code" : "my_sign_up" ) );
    Dom.text( Dom.get( "mine-waiting" ) , Phone.text( pass ? "changes_waiting" : "sign_up_waiting" ) );
    Dom.show( Dom.get( "mine-waiting" ) , code !== "" );
    if ( link ) {
      const draft = Phone.read( "draft" );
      Dom.text( Dom.get( "mine-waiting" ) , draft && draft.unsent ? Phone.text( "link_unsent" ) : Phone.text( "link_saved" ) );
      Dom.show( Dom.get( "mine-waiting" ) , Boolean( draft ) );
    }
    Dom.show( Dom.get( "mine-tabs" ) , pass !== "" );
    Dom.text( Dom.get( "edit" ) , Phone.text( pass || link ? "edit" : "edit_sign_up" ) );
    // With a link there is nothing to edit until it was loaded once.
    Dom.show( Dom.get( "edit" ) , Phone.key !== "" && ( !link || Phone.read( "known" ) !== null ) );
    this.show( pass && Phone.get( "shown" ) === "barcode" ? "barcode" : "qr" );
  },

  show( as ) {
    const bars = as === "barcode";
    Phone.set( "shown" , as );
    [ [ "tab-qr" , !bars ] , [ "tab-barcode" , bars ] ].forEach( ( [ id , on ] ) => {
      Dom.get( id ).classList.toggle( "active" , on );
      Dom.get( id ).setAttribute( "aria-pressed" , String( on ) );
    } );
    const holder = Dom.get( "mine-code" );
    if ( bars ) holder.replaceChildren( this.bars( this.pass ) );
    else ClosetPass.paint( holder , this.data , Math.min( 340 , document.documentElement.clientWidth - 72 ) );
    Dom.text( Dom.get( "mine-number" ) , this.pass );
    Dom.show( Dom.get( "mine-number" ) , bars );
  },

  // The striped barcode, with the white a scanner needs at both ends.
  bars( barcode ) {
    const widths = Array.from( ClosetPrintPage.barcode( barcode ) , Number );
    let at = 10 , path = "";
    widths.forEach( ( wide , index ) => {
      if ( index % 2 === 0 ) path += "M" + at + " 0h" + wide + "v50h" + -wide + "z";
      at += wide;
    } );
    const svg = ClosetPrintPage.node( "svg" , { viewBox: "0 0 " + ( at + 10 ) + " 50" , preserveAspectRatio: "none" , role: "img" , "aria-label": barcode , class: "site-bars" } );
    svg.append( ClosetPrintPage.node( "path" , { d: path } ) );
    return svg;
  },

  // ---- a picture of it ------------------------------------------------------

  load( source ) {
    return new Promise( ( resolve , reject ) => {
      const image = new Image();
      image.onload = () => resolve( image );
      image.onerror = reject;
      image.src = source;
    } );
  },

  // The logo, the code and the number, to the phone's own share sheet, or as a
  // download where there is none.
  async save() {
    const canvas = Dom.el( "canvas" );
    canvas.width = 900;
    canvas.height = this.pass ? 1260 : 1160;
    const context = canvas.getContext( "2d" );
    context.fillStyle = "#ffffff";
    context.fillRect( 0 , 0 , canvas.width , canvas.height );
    const logo = await this.load( "/img/logo.png" );
    context.drawImage( logo , 200 , 30 , 500 , 500 * logo.height / logo.width );
    const code = ClosetPass.canvas( this.data , 780 );
    context.drawImage( code , Math.round( ( canvas.width - code.width ) / 2 ) , 300 + Math.round( ( 780 - code.height ) / 2 ) );
    if ( this.pass ) {
      context.fillStyle = "#212529";
      context.font = "600 52px ui-monospace, Menlo, Consolas, monospace";
      context.textAlign = "center";
      context.fillText( this.pass , canvas.width / 2 , 1180 , 840 );
    }
    const picture = await new Promise( ( resolve ) => canvas.toBlob( resolve , "image/png" ) );
    const file = new File( [ picture ] , "masters-closet.png" , { type: "image/png" } );
    if ( navigator.canShare && navigator.canShare( { files: [ file ] } ) && navigator.maxTouchPoints > 0 ) {
      try {
        await navigator.share( { files: [ file ] } );
        return;
      } catch ( error ) {
        if ( error.name === "AbortError" ) return;
      }
    }
    const link = Dom.el( "a" , { attrs: { href: URL.createObjectURL( picture ) , download: file.name } } );
    document.body.append( link );
    link.click();
    link.remove();
  },
};
Home.start();
