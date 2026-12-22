<?php
// Use WordPress core's shortcode parser, output escaping and filters. The
// charset filter avoids needing a database or a user account.
define( 'ABSPATH', '/usr/src/wordpress/' );
define( 'WPINC', 'wp-includes' );
foreach ( array( 'compat', 'utf8', 'plugin', 'formatting', 'shortcodes', 'kses', 'functions' ) as $file ) {
	require_once ABSPATH . WPINC . '/' . $file . '.php';
}
add_filter( 'pre_option_blog_charset', static fn() => 'UTF-8' );
require 'examples/wordpress/fair-tickets.php';

if ( '' !== do_shortcode( '[fair_tickets origin="https://other.example"]' ) ) {
	throw new Exception( 'Unconfigured shortcode must stay hidden.' );
}
define( 'FAIRFIRST_TICKETS_ORIGIN', 'https://tickets.example' );
$rendered = array();
foreach ( json_decode( getenv( 'TEST_CASES' ), true, 512, JSON_THROW_ON_ERROR ) as $name => $settings ) {
	$code = '[fair_tickets';
	foreach ( $settings as $key => $value ) {
		$code .= " $key='$value'";
	}
	$rendered[ $name ] = do_shortcode( $code . ']' );
}
echo json_encode( $rendered, JSON_THROW_ON_ERROR );
