// The print helper's card on Account. It shows a one-line command for one
// kind of computer, which fetches the helper (cmd/client) in a terminal, so no
// browser's download checks are in the way, and installs it. Nothing in the
// command is secret: the helper only prints for this closet's own pages.
const ClientDownload = {
  // The closet's names for each build.
  SYSTEMS: [ "windows" , "macos-arm64" , "macos-intel" , "linux" ],

  init( me ) {
    const panel = Dom.get( "client-panel" );
    if ( !me.closet_enabled || me.viewing ) return;
    Dom.show( panel , true );
    const select = Dom.get( "client-os" );
    select.replaceChildren( ...this.SYSTEMS.map( ( each ) => Dom.el( "option" , { text: I18n.get( "account.client_system_" + each.replace( "-" , "_" ) ) , attrs: { value: each } } ) ) );
    select.value = this.detect();
    this.show();
    PrintHelper.init();
    if ( this.bound ) return;
    this.bound = true;
    select.addEventListener( "change" , () => this.show() );
    Dom.onPress( Dom.get( "client-copy" ) , async () => {
      await Dom.copy( Dom.get( "client-command" ) );
      PrintHelper.expect();
    } );
  },

  show() {
    const system = Dom.get( "client-os" ).value;
    const windows = system === "windows";
    Dom.text( Dom.get( "client-run" ) , I18n.get( windows ? "account.client_run_windows" : "account.client_run_unix" ) );
    Dom.text( Dom.get( "client-command" ) , this.command( windows , window.location.origin + "/api/client/binary?os=" + system , window.location.origin ) );
  },

  // PowerShell on Windows, which every Windows has with curl.exe; the shell of
  // Terminal on a Mac or Linux. Each fetches the helper into the temporary
  // folder, installs it from there for this closet, and removes that copy.
  // Out-Host: PowerShell waits for a program without a window, and shows what
  // it says, only when that is passed on.
  command( windows , url , closet ) {
    if ( windows ) {
      return "$f=\"$env:TEMP\\closet.exe\"; curl.exe -fLo $f \"" + url + "\"; if ($?) { & $f install '" + closet + "' | Out-Host }; Remove-Item $f -ErrorAction Ignore";
    }
    return "f=\"${TMPDIR:-/tmp}/closet\"; curl -fLo \"$f\" \"" + url + "\" && chmod +x \"$f\" && \"$f\" install '" + closet + "'; rm -f \"$f\"";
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
