// The print helper's card on Account. Everyone with the closet sees whether
// the helper runs on this computer (print_helper.js). Admins also get the
// install steps: a one-line command for one kind of computer, which fetches
// the helper (cmd/client) in a terminal, so no browser's download checks are
// in the way, checks that it is the build the closet lists, by its sha512,
// and installs it. Each command carries an install token, made when the admin
// asks (POST /api/client/install), that fetches the program and is spent once
// by the helper on a token of its own; nothing on the server is public. The
// list below them is every helper installed, each with a Revoke.
const ClientDownload = {
  // The closet's names for each build.
  SYSTEMS: [ "windows" , "macos-arm64" , "macos-intel" , "linux" ],

  // The sha512 of each build, by system, once the closet has said.
  files: null,
  // The install token the command carries, once made, and when it ends.
  token: "",
  expires: null,

  init( me ) {
    const panel = Dom.get( "client-panel" );
    if ( !me.closet_enabled || me.viewing ) return;
    Dom.show( panel , true );
    PrintHelper.init();
    const admin = App.isAdmin( me );
    Dom.show( Dom.get( "client-install" ) , admin );
    if ( !admin ) return;
    const select = Dom.get( "client-os" );
    select.replaceChildren( ...this.SYSTEMS.map( ( each ) => Dom.el( "option" , { text: I18n.get( "account.client_system_" + each.replace( "-" , "_" ) ) , attrs: { value: each } } ) ) );
    select.value = this.detect();
    this.load();
    this.loadHelpers();
    if ( this.bound ) return;
    this.bound = true;
    select.addEventListener( "change" , () => ( this.files ? this.show() : this.load() ) );
    Dom.onPress( Dom.get( "client-make" ) , () => this.make() );
    Dom.onPress( Dom.get( "client-copy" ) , async () => {
      await Dom.copy( Dom.get( "client-command" ) );
      PrintHelper.expect();
    } );
  },

  async load() {
    let problem = "";
    this.show( problem );
    try {
      this.files = ( await Api.clientVersion() ).files;
    } catch ( error ) {
      problem = error.message;
    }
    this.show( problem );
  },

  // A new install token, for the command.
  async make() {
    try {
      const made = await Api.clientInstall();
      this.token = made.token;
      this.expires = new Date( made.expires_at );
      this.show();
    } catch ( error ) {
      this.show( error.message );
    }
  },

  // The command for the chosen system. There is none without its hash and an
  // install token: then problem, that the closet has no such program, or how
  // to make one stands in its place.
  show( problem ) {
    const system = Dom.get( "client-os" ).value;
    const hash = this.files && this.files[ system ];
    const live = Boolean( this.token ) && this.expires > new Date();
    if ( !live ) this.token = "";
    Dom.get( "client-copy" ).disabled = !hash || !live;
    const windows = system === "windows";
    Dom.text( Dom.get( "client-run" ) , I18n.get( windows ? "account.client_run_windows" : "account.client_run_unix" ) );
    const command = hash && live ? this.command( system , hash , window.location.origin , this.token , I18n.get( "account.client_mismatch" ) ) : "";
    const missing = this.files && !hash ? I18n.get( "errors.client_missing" ) : "";
    Dom.text( Dom.get( "client-command" ) , problem || command || missing || I18n.get( "account.client_make_first" ) );
    Dom.text( Dom.get( "client-expires" ) , command ? I18n.get( "account.client_expires" ).replace( "{time}" , () => this.expires.toLocaleTimeString( [] , { hour: "numeric" , minute: "2-digit" } ) ) : "" );
  },

  // Every helper installed, newest first, each with a Revoke.
  async loadHelpers() {
    const list = Dom.get( "client-helpers" );
    let helpers = [];
    try {
      helpers = ( await Api.clientHelpers() ).helpers;
    } catch ( error ) {
      list.replaceChildren( Dom.el( "li" , { class: "text-danger" , text: error.message } ) );
      return;
    }
    if ( !helpers.length ) {
      list.replaceChildren( Dom.el( "li" , { class: "text-body-secondary" , text: I18n.get( "account.client_helpers_none" ) } ) );
      return;
    }
    list.replaceChildren( ...helpers.map( ( helper ) => this.helperRow( helper ) ) );
  },

  helperRow( helper ) {
    const name = helper.name || I18n.get( "account.client_helper_unnamed" );
    const who = helper.created_by_name || "#" + helper.created_by;
    const row = Dom.el( "li" , { class: "d-flex flex-wrap align-items-center gap-2 py-1" , attrs: { "data-key": helper.id } , children: [
      Dom.el( "strong" , { text: name } ),
      Dom.el( "span" , { class: "text-body-secondary small" , text: I18n.get( "account.client_helper_made" ).replace( "{who}" , () => who ) } ),
      Dom.when( helper.last_used_at , I18n.get( "account.client_helper_never" ) ),
    ] } );
    if ( helper.revoked_at ) {
      row.appendChild( Dom.badge( I18n.get( "account.client_helper_revoked" ) , "secondary" ) );
      return row;
    }
    row.appendChild( Dom.el( "button" , { class: "btn btn-outline-danger btn-sm" , text: I18n.get( "account.client_helper_revoke" ) , attrs: { type: "button" } , on: { click: async () => {
      if ( !await Dom.confirm( I18n.get( "account.client_helper_revoke_confirm" ).replace( "{name}" , () => name ) ) ) return;
      try {
        await Api.revokeClientHelper( helper.id );
      } catch ( error ) {
        Dom.toast( error.message , "error" );
      }
      await this.loadHelpers();
    } } } ) );
    return row;
  },

  // PowerShell on Windows, which every Windows has with curl.exe; the shell of
  // Terminal on a Mac or Linux. Each fetches the helper into the temporary
  // folder, checks its sha512, installs it from there for this closet, and
  // removes that copy. One with another hash is never run: mismatch is said
  // instead.
  // The install token goes in the download's X-Closet-Helper header and to
  // install, which spends it. It is URL-safe, so needs no quoting of its own.
  // Out-Host: PowerShell waits for a program without a window, and shows what
  // it says, only when that is passed on.
  command( system , hash , closet , token , mismatch ) {
    const url = closet + "/api/client/binary?os=" + system;
    const header = "X-Closet-Helper: " + token;
    if ( system === "windows" ) {
      return "$f=\"$env:TEMP\\closet.exe\"; curl.exe -fLo $f -H '" + header + "' \"" + url + "\"; if ($?) { if ((Get-FileHash -LiteralPath $f -Algorithm SHA512).Hash -eq '" + hash + "') { & $f install '" + closet + "' '" + token + "' | Out-Host } else { Write-Host '" + mismatch.replace( /['\u2018\u2019]/g , "$&$&" ) + "' } }; Remove-Item $f -ErrorAction Ignore";
    }
    // A Mac has shasum, and Linux sha512sum. mktemp: a name nobody else on the
    // computer could have taken, or change after the check.
    const sum = system === "linux" ? "sha512sum" : "shasum -a 512";
    return "f=\"$(mktemp)\" && curl -fLo \"$f\" -H '" + header + "' \"" + url + "\" && if " + sum + " < \"$f\" | grep -q '^" + hash + " '; then chmod +x \"$f\" && \"$f\" install '" + closet + "' '" + token + "'; else echo '" + mismatch.replace( /'/g , "'\\''" ) + "'; fi; rm -f \"$f\"";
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
