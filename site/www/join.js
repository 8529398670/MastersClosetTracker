// The form: signing up before a first visit, or changing what the closet has.
// It is the desk's own (family_form.js), and saving it only makes a new code.
const Join = {
  // As the closet's setting allows at most. The desk applies its own limit.
  MOST: 50,

  async start() {
    await Phone.start();
    if ( !Phone.key ) return Phone.notice( "no_form" );
    const editing = Phone.get( "pass" ) !== "";
    const known = editing ? Phone.read( "known" ) : null;
    const draft = Phone.read( "draft" );
    this.editing = editing;
    this.blank = editing && PhoneCode.paths().some( ( path ) => !known || !( path in known ) );
    this.form = new FamilyForm( Dom.get( "form" ) , {
      phone: true , blank: this.blank , values: { max_family_size: this.MOST },
      family: known ? PhoneCode.record( known ) : null,
    } );
    // What nobody changed yet.
    this.before = PhoneCode.sheet( this.form.read() );
    if ( draft ) this.form.fill( PhoneCode.record( draft.sheet , known ? PhoneCode.record( known ) : {} ) );
    Dom.text( Dom.get( "form-title" ) , Phone.text( editing ? "edit" : "sign_up" ) );
    Dom.text( Dom.get( "form-body" ) , Phone.text( editing ? "edit_body" : "sign_up_body" ) );
    Dom.text( Dom.get( "form-blank" ) , Phone.text( known ? "partial_body" : "blank_body" ) );
    Dom.show( Dom.get( "form-blank" ) , this.blank );
    Dom.show( Dom.get( "form-card" ) , true );
    Dom.onPress( Dom.get( "form-save" ) , () => this.save() );
  },

  async save() {
    if ( !this.editing && !this.form.valid() ) return;
    const now = PhoneCode.sheet( this.form.read() );
    try {
      if ( this.editing ) await Phone.propose( PhoneCode.changes( this.before , now ) );
      else await Phone.signUp( now );
    } catch ( error ) {
      Phone.notice( "failed" );
      window.scrollTo( 0 , 0 );
      return;
    }
    window.location.href = "/";
  },
};
Join.start();
