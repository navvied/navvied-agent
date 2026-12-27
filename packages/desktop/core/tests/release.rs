use navvied_desktop_core::release::release_name;
use semver::Version;

fn newer(remote: &str, installed: &str) -> bool {
    Version::parse(remote).unwrap() > Version::parse(installed).unwrap()
}

#[test]
fn the_updater_of_an_installed_app_takes_a_four_number_release_and_every_release_after_it() {
    assert!(newer("0.4.5+1", "0.4.5"));
    assert!(newer("0.4.5+2", "0.4.5+1"));
    assert!(newer("0.4.5+10", "0.4.5+9"));
    assert!(newer("0.4.6", "0.4.5+1"));
    assert!(!newer("0.4.5", "0.4.5+1"));
    assert!(!newer("0.4.5+1", "0.4.5+1"));
}

#[test]
fn a_person_sees_the_release_name_and_never_the_desktop_semver() {
    assert_eq!(release_name("0.4.5+1"), "0.4.5.1");
    assert_eq!(release_name("0.4.6"), "0.4.6");
    assert_eq!(release_name("1.2.3+65535"), "1.2.3.65535");
    assert_eq!(release_name("1.2.3+abc"), "1.2.3+abc");
    assert_eq!(release_name("1.2.3+"), "1.2.3+");
}
