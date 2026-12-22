<?php
/**
 * Plugin Name: FairFirst Tickets
 * Description: Show the organizer's ticket catalog with the [fair_tickets] shortcode.
 * Version: 0.1.0
 * License: Apache-2.0
 */

defined( 'ABSPATH' ) || exit;

function fairfirst_tickets_shortcode( $attributes ) {
	// Only the administrator can select a destination, in wp-config.php.
	$origin = defined( 'FAIRFIRST_TICKETS_ORIGIN' ) ? FAIRFIRST_TICKETS_ORIGIN : '';
	if ( ! is_string( $origin ) || ! preg_match( '~\Ahttps://(?:[a-z0-9-]+\.)+[a-z0-9-]+\z~i', $origin )
		|| preg_match( '/\.invalid\z/i', $origin ) ) {
		return '';
	}

	$options = shortcode_atts(
		array(
			'event'  => '',
			'layout' => 'list',
			'limit'  => '3',
			'locale' => 'en',
			'title'  => 'Tickets',
		),
		$attributes
	);
	$event  = trim( $options['event'] );
	$button = 'button' === $options['layout'];
	if ( ! in_array( $options['layout'], array( 'list', 'button' ), true )
		|| ( $button && '' === $event )
		|| ! preg_match( '/\A.{0,160}\z/u', $event )
		|| ! preg_match( '/\A(?:[1-9]|1[0-9]|20)\z/', $options['limit'] )
		|| ! in_array( $options['locale'], array( 'en', 'zh-TW', 'fr', 'de', 'ja' ), true ) ) {
		return '';
	}

	$selection = array( 'locale' => $options['locale'] );
	if ( '' !== $event ) {
		$selection['event'] = $event;
	}
	$query  = http_build_query( $selection, '', '&', PHP_QUERY_RFC3986 );
	$embed  = $origin . '/embed?' . $query . '&limit=' . $options['limit'];
	$embed .= $button ? '&layout=button' : '';
	$title  = trim( $options['title'] );
	$title  = '' === $title ? 'Tickets' : $title;
	$height = $button ? 112 : ( '' !== $event || '1' === $options['limit'] ? 300 : 600 );

	return sprintf(
		'<iframe title="%1$s" src="%2$s" height="%3$d" loading="lazy" referrerpolicy="no-referrer" style="display:block;width:100%%;border:0"></iframe>' .
		'<a href="%4$s" target="_blank" rel="noopener noreferrer">%5$s</a>',
		esc_attr( $title ),
		esc_url( $embed, array( 'https' ) ),
		$height,
		esc_url( $origin . '/?' . $query, array( 'https' ) ),
		esc_html( $title )
	);
}
add_shortcode( 'fair_tickets', 'fairfirst_tickets_shortcode' );
