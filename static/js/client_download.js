// The laptop client's card on Account: a download for this computer, as far
// as the browser says what it is, and for the others. Each download comes
// signed in as this account, once (server/routes/client.go).
const ClientDownload = {
  // The closet's names for each build, with the words for each.
  SYSTEMS: [ "windows" , "macos-arm64" , "macos-intel" , "linux" ],

  init( me ) {
    const panel = Dom.get( "client-panel" );
    if ( !me.closet_enabled || me.viewing ) return;
    Dom.show( panel , true );
    Dom.show( Dom.get( "client-here" ) , ClosetClient.on );
    const mine = this.detect();
    const button = Dom.get( "client-download" );
    button.href = this.address( mine );
    Dom.text( button , I18n.get( "account.client_download_" + mine.replace( "-" , "_" ) ) );
    Dom.get( "client-others" ).replaceChildren( ...this.SYSTEMS.filter( ( each ) => each !== mine ).flatMap( ( each , at ) => [
      ...( at ? [ document.createTextNode( " · " ) ] : [] ),
      Dom.el( "a" , { text: I18n.get( "account.client_system_" + each.replace( "-" , "_" ) ) , attrs: { href: this.address( each ) , download: "" } } ),
    ] ) );
  },

  address( system ) {
    return "/api/client/download?os=" + encodeURIComponent( system );
  },

  // Windows, a Mac (Apple silicon: browsers do not tell the two kinds apart,
  // and Intel Macs are no longer made), or Linux.
  detect() {
    const said = ( ( navigator.userAgentData && navigator.userAgentData.platform ) || navigator.platform || navigator.userAgent || "" ).toLowerCase();
    if ( said.includes( "win" ) ) return "windows";
    if ( said.includes( "mac" ) ) return "macos-arm64";
    if ( said.includes( "linux" ) || said.includes( "x11" ) ) return "linux";
    return "windows";
  },
};
