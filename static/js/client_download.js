// The laptop client's card on Account. It makes a one-line command for one
// kind of computer and a 4-digit PIN (server/routes/client.go). The command
// fetches the program in a terminal, so no browser's download checks are in
// the way, and installs it; the closet then opens in the browser on that
// laptop and asks for the PIN, which signs it in as this account.
const ClientDownload = {
  // The closet's names for each build.
  SYSTEMS: [ "windows" , "macos-arm64" , "macos-intel" , "linux" ],

  init( me ) {
    const panel = Dom.get( "client-panel" );
    if ( !me.closet_enabled || me.viewing ) return;
    Dom.show( panel , true );
    Dom.show( Dom.get( "client-here" ) , ClosetClient.on );
    const select = Dom.get( "client-os" );
    const mine = this.detect();
    select.replaceChildren( ...this.SYSTEMS.map( ( each ) => Dom.el( "option" , { text: I18n.get( "account.client_system_" + each.replace( "-" , "_" ) ) , attrs: { value: each } } ) ) );
    select.value = mine;
    if ( this.bound ) return;
    this.bound = true;
    select.addEventListener( "change" , () => Dom.show( Dom.get( "client-ready" ) , false ) );
    Dom.onPress( Dom.get( "client-make" ) , () => this.make() );
    Dom.onPress( Dom.get( "client-copy" ) , () => Dom.copy( Dom.get( "client-command" ) ) );
  },

  async make() {
    const system = Dom.get( "client-os" ).value;
    let made;
    try {
      made = await Api.post( "/api/client/link" , { os: system } );
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
      return;
    }
    const windows = system === "windows";
    // The closet key goes in the command, never to the server: the program
    // hands it to the browser (cmd/client/pair.go), as a sign-in link does.
    const key = ClosetLink.share;
    Dom.text( Dom.get( "client-run" ) , I18n.get( windows ? "account.client_run_windows" : "account.client_run_unix" ) );
    Dom.text( Dom.get( "client-command" ) , this.command( windows , made.url , key ) );
    Dom.text( Dom.get( "client-key-note" ) , I18n.get( key ? "account.client_has_key" : "account.client_no_key" ) );
    Dom.text( Dom.get( "client-pin" ) , made.pin );
    Dom.show( Dom.get( "client-ready" ) , true );
  },

  // PowerShell on Windows, which every Windows has with curl.exe; the shell of
  // Terminal on a Mac or Linux. Each fetches the program into the temporary
  // folder, installs it from there, and removes that copy.
  command( windows , url , key ) {
    if ( windows ) {
      const args = key ? "'install','--key','" + key + "'" : "install";
      return "$f=\"$env:TEMP\\closet.exe\"; curl.exe -fLo $f \"" + url + "\"; if ($?) { $p=Start-Process $f -ArgumentList " + args + " -Wait -PassThru;" +
        " if ($p.ExitCode) { Get-Content -Tail 5 \"$env:LOCALAPPDATA\\MastersCloset\\client.log\" } }; Remove-Item $f -ErrorAction Ignore";
    }
    return "f=\"${TMPDIR:-/tmp}/closet\"; curl -fLo \"$f\" \"" + url + "\" && chmod +x \"$f\" && \"$f\" install" + ( key ? " --key '" + key + "'" : "" ) + "; rm -f \"$f\"";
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
