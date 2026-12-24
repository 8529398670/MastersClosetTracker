// QR codes: for the authenticator app, and for getting a login or invite link
// onto a phone without typing it.
const Qr = {
  // The look of families' codes (closet/look.js) as this browser last knew it: the
  // settings that hold it are sealed while the closet is locked. It is no secret.
  LOOK: "closet-look",
  keep( look ) {
    try { window.localStorage.setItem( this.LOOK , JSON.stringify( look ) ); } catch ( error ) { /* the default next time */ }
  },
  // Answers when draw has the look.
  ready() {
    if ( ClosetPass.using ) return ClosetPass.ready;
    let kept = null;
    try { kept = JSON.parse( window.localStorage.getItem( this.LOOK ) ); } catch ( error ) { /* the default */ }
    return ClosetPass.use( ClosetLook.read( kept ) );
  },

  // In that look, once ready. Drawn three times as large as it is shown, for
  // sharp screens.
  draw( canvas , text ) {
    const across = ClosetPass.layout( text ).getModuleCount() + 8;
    const drawn = ClosetPass.canvas( text , across * 15 );
    canvas.width = canvas.height = drawn.width;
    canvas.style.width = across * 5 + "px";
    canvas.getContext( "2d" ).drawImage( drawn , 0 , 0 );
  },

  // A button that shows and hides the code for the link in value. A link is
  // spent once used, so whoever shows a new one calls hide, or the code on
  // screen would still be the old link's.
  toggle( button , canvas , value ) {
    button.addEventListener( "click" , async () => {
      if ( !canvas.hidden ) return this.hide( canvas );
      await this.ready();
      this.draw( canvas , value.textContent );
      Dom.show( canvas , true );
    } );
  },

  hide( canvas ) {
    Dom.show( canvas , false );
  },
};
