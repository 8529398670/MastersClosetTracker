// The remote backup card on the owner's Jobs screen: where the second copy
// goes, the access key for it, and how the last one went. jobs.js starts it
// and refreshes it whenever a job starts or ends. The key goes to the server
// once, and no answer has it.
const RemoteBackup = {
  init() {
    Dom.onSubmit( Dom.get( "remote-backup-form" ) , ( event ) => this.onSave( event ) );
    Dom.onPress( Dom.get( "remote-backup-run" ) , () => this.act( () => Api.runRemoteBackup() , "remote_backup.started" ) );
    Dom.onPress( Dom.get( "remote-backup-remove" ) , async () => {
      if ( await Dom.confirm( I18n.get( "remote_backup.remove_confirm" ) ) ) await this.act( () => Api.deleteRemoteBackup() , "remote_backup.removed" );
    } );
  },

  async act( send , said ) {
    try {
      await send();
      Dom.toast( I18n.get( said ) , "ok" );
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
      return false;
    }
    await this.refresh();
    return true;
  },

  async onSave( event ) {
    event.preventDefault();
    const token = Dom.get( "remote-backup-token" );
    if ( await this.act( () => Api.saveRemoteBackup( Dom.get( "remote-backup-url" ).value , token.value ) , "remote_backup.saved" ) ) token.value = "";
  },

  async refresh() {
    let now;
    try {
      now = await Api.remoteBackup();
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
      return;
    }
    Dom.text( Dom.get( "remote-backup-state" ) , I18n.get( now.ready ? "remote_backup.on" : "remote_backup.off" ).replace( "{url}" , () => now.url ) );
    Dom.show( Dom.get( "remote-backup-actions" ) , now.has_key );
    Dom.show( Dom.get( "remote-backup-run" ) , now.ready );
    Dom.show( Dom.get( "remote-backup-last" ) , now.has_key );
    Dom.text( Dom.get( "remote-backup-last" ) , now.last_at
      ? I18n.get( "remote_backup.last" ).replace( "{when}" , Dom.ago( new Date( now.last_at ) ) ).replace( "{size}" , Dom.size( now.last_bytes ) ).replace( "{count}" , now.kept )
      : I18n.get( "remote_backup.none_yet" ) );
    const expires = now.has_key && now.expires_at ? new Date( now.expires_at ) : null;
    const soon = Boolean( expires ) && expires.getTime() - Date.now() < 45 * 24 * 3600 * 1000;
    Dom.show( Dom.get( "remote-backup-expiry" ) , soon );
    if ( soon ) Dom.text( Dom.get( "remote-backup-expiry" ) , I18n.get( "remote_backup.expires" ).replace( "{date}" , expires.toLocaleDateString() ) );
    const url = Dom.get( "remote-backup-url" );
    if ( !url.value && document.activeElement !== url ) url.value = now.url;
  },
};
