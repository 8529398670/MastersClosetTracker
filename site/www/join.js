// The page with the form: signing up before a first visit (family_form.js), or
// editing what the closet has (edit_form.js). Saving it only makes a new code.
const Join = {
  // As the closet's setting allows at most. The desk applies its own limit.
  MOST: 50,

  async start() {
    await Phone.start();
    if ( !Phone.key ) return Phone.notice( "no_form" );
    const editing = Phone.get( "pass" ) !== "";
    const { sheet = null } = Phone.read( "draft" ) || {};
    this.editing = editing;
    if ( editing ) {
      const known = Phone.known();
      this.form = new EditForm( Dom.get( "form" ) , { known: known , draft: sheet , most: this.MOST } );
      Dom.show( Dom.get( "form-partial" ) , PhoneCode.MINIMAL.some( ( path ) => !( path in known.sheet ) && !known.on_file.includes( path ) ) );
    } else {
      this.form = new FamilyForm( Dom.get( "form" ) , { phone: true , values: { max_family_size: this.MOST } } );
      if ( sheet ) this.form.fill( PhoneCode.record( sheet ) );
    }
    Dom.text( Dom.get( "form-title" ) , Phone.text( editing ? "edit" : "sign_up" ) );
    Dom.text( Dom.get( "form-body" ) , Phone.text( editing ? "edit_body" : "sign_up_body" ) );
    Dom.show( Dom.get( "form-card" ) , true );
    Dom.onPress( Dom.get( "form-save" ) , () => this.save() );
  },

  async save() {
    if ( !this.form.valid() ) return;
    try {
      if ( this.editing ) await Phone.propose( this.form.changes() );
      else await Phone.signUp( this.form.sheet() );
    } catch ( error ) {
      Phone.notice( "failed" );
      window.scrollTo( 0 , 0 );
      return;
    }
    window.location.href = "/";
  },
};
Join.start();
