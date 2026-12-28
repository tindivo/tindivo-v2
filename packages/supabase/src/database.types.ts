export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[]

export type Database = {
  public: {
    Tables: {
      address_directory: {
        Row: {
          accuracy_m: number | null
          created_at: string
          customer_name: string | null
          id: string
          imported_at: string | null
          is_default: boolean
          last_used_at: string | null
          lat: number | null
          legacy_address_id: string | null
          legacy_created_at: string | null
          lng: number | null
          phone: string
          reference: string
          source: Database["public"]["Enums"]["address_source"]
          times_used: number
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          accuracy_m?: number | null
          created_at?: string
          customer_name?: string | null
          id?: string
          imported_at?: string | null
          is_default?: boolean
          last_used_at?: string | null
          lat?: number | null
          legacy_address_id?: string | null
          legacy_created_at?: string | null
          lng?: number | null
          phone: string
          reference: string
          source: Database["public"]["Enums"]["address_source"]
          times_used?: number
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          accuracy_m?: number | null
          created_at?: string
          customer_name?: string | null
          id?: string
          imported_at?: string | null
          is_default?: boolean
          last_used_at?: string | null
          lat?: number | null
          legacy_address_id?: string | null
          legacy_created_at?: string | null
          lng?: number | null
          phone?: string
          reference?: string
          source?: Database["public"]["Enums"]["address_source"]
          times_used?: number
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "address_directory_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      admin_alerts: {
        Row: {
          created_at: string
          id: string
          payload: Json
          resolved_at: string | null
          resolved_by: string | null
          type: string
        }
        Insert: {
          created_at?: string
          id?: string
          payload: Json
          resolved_at?: string | null
          resolved_by?: string | null
          type: string
        }
        Update: {
          created_at?: string
          id?: string
          payload?: Json
          resolved_at?: string | null
          resolved_by?: string | null
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "admin_alerts_resolved_by_fkey"
            columns: ["resolved_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      app_settings: {
        Row: {
          key: string
          updated_at: string
          updated_by: string | null
          value: Json
        }
        Insert: {
          key: string
          updated_at?: string
          updated_by?: string | null
          value: Json
        }
        Update: {
          key?: string
          updated_at?: string
          updated_by?: string | null
          value?: Json
        }
        Relationships: [
          {
            foreignKeyName: "app_settings_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      business_charges: {
        Row: {
          amount: number
          business_id: string
          charge_type: string
          created_at: string
          description: string | null
          id: string
          order_id: string | null
          payment_id: string | null
          report_id: string | null
          settled_at: string | null
          status: string
        }
        Insert: {
          amount: number
          business_id: string
          charge_type: string
          created_at?: string
          description?: string | null
          id?: string
          order_id?: string | null
          payment_id?: string | null
          report_id?: string | null
          settled_at?: string | null
          status?: string
        }
        Update: {
          amount?: number
          business_id?: string
          charge_type?: string
          created_at?: string
          description?: string | null
          id?: string
          order_id?: string | null
          payment_id?: string | null
          report_id?: string | null
          settled_at?: string | null
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "business_charges_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "business_charges_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "business_charges_payment_id_fkey"
            columns: ["payment_id"]
            isOneToOne: false
            referencedRelation: "restaurant_payments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "business_charges_report_id_fkey"
            columns: ["report_id"]
            isOneToOne: false
            referencedRelation: "reports"
            referencedColumns: ["id"]
          },
        ]
      }
      business_payment_qrs: {
        Row: {
          account_name: string
          account_number: string
          business_id: string
          created_at: string
          id: string
          qr_url: string | null
          slot: number
          updated_at: string
          wallet: Database["public"]["Enums"]["payment_wallet"]
        }
        Insert: {
          account_name: string
          account_number: string
          business_id: string
          created_at?: string
          id?: string
          qr_url?: string | null
          slot: number
          updated_at?: string
          wallet?: Database["public"]["Enums"]["payment_wallet"]
        }
        Update: {
          account_name?: string
          account_number?: string
          business_id?: string
          created_at?: string
          id?: string
          qr_url?: string | null
          slot?: number
          updated_at?: string
          wallet?: Database["public"]["Enums"]["payment_wallet"]
        }
        Relationships: [
          {
            foreignKeyName: "business_payment_qrs_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      business_schedule: {
        Row: {
          business_id: string
          crosses_midnight: boolean
          day_of_week: number
          id: string
          is_open: boolean
          shift1_end: string | null
          shift1_start: string | null
          shift2_end: string | null
          shift2_start: string | null
          updated_at: string
        }
        Insert: {
          business_id: string
          crosses_midnight?: boolean
          day_of_week: number
          id?: string
          is_open?: boolean
          shift1_end?: string | null
          shift1_start?: string | null
          shift2_end?: string | null
          shift2_start?: string | null
          updated_at?: string
        }
        Update: {
          business_id?: string
          crosses_midnight?: boolean
          day_of_week?: number
          id?: string
          is_open?: boolean
          shift1_end?: string | null
          shift1_start?: string | null
          shift2_end?: string | null
          shift2_start?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "business_schedule_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      business_service_days: {
        Row: {
          business_id: string
          change_available: number | null
          closes_early_at: string | null
          confirmed_at: string
          confirmed_by: string | null
          note: string | null
          service_date: string
          status: string
        }
        Insert: {
          business_id: string
          change_available?: number | null
          closes_early_at?: string | null
          confirmed_at?: string
          confirmed_by?: string | null
          note?: string | null
          service_date: string
          status: string
        }
        Update: {
          business_id?: string
          change_available?: number | null
          closes_early_at?: string | null
          confirmed_at?: string
          confirmed_by?: string | null
          note?: string | null
          service_date?: string
          status?: string
        }
        Relationships: [
          {
            foreignKeyName: "business_service_days_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "business_service_days_confirmed_by_fkey"
            columns: ["confirmed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      businesses: {
        Row: {
          accent_color: string
          accepting_orders_until: string | null
          accepts_web_delivery: boolean
          accepts_web_pickup: boolean
          address: string | null
          balance_due: number
          banner_url: string | null
          block_reason: string | null
          blocked_for_debt: boolean
          categoria: string[] | null
          commission_override_delivery: number | null
          commission_override_pickup: number | null
          coordinates_lat: number | null
          coordinates_lng: number | null
          created_at: string
          default_payment_qr_slot: number
          delivery_fee: number
          estimated_eta_max: number
          estimated_eta_min: number
          featured_title: string | null
          id: string
          is_active: boolean
          is_blocked: boolean
          last_payment_at: string | null
          last_settlement_at: string | null
          logo_url: string | null
          name: string
          phone: string | null
          plin_number: string | null
          primary_capability:
            | Database["public"]["Enums"]["business_primary_capability"]
            | null
          publishes_catalog: boolean
          qr_url: string | null
          slug: string
          tagline: string | null
          updated_at: string
          user_id: string
          uses_tindivo_drivers: boolean
          whatsapp_number: string | null
          yape_number: string | null
        }
        Insert: {
          accent_color?: string
          accepting_orders_until?: string | null
          accepts_web_delivery?: boolean
          accepts_web_pickup?: boolean
          address?: string | null
          balance_due?: number
          banner_url?: string | null
          block_reason?: string | null
          blocked_for_debt?: boolean
          categoria?: string[] | null
          commission_override_delivery?: number | null
          commission_override_pickup?: number | null
          coordinates_lat?: number | null
          coordinates_lng?: number | null
          created_at?: string
          default_payment_qr_slot?: number
          delivery_fee?: number
          estimated_eta_max?: number
          estimated_eta_min?: number
          featured_title?: string | null
          id?: string
          is_active?: boolean
          is_blocked?: boolean
          last_payment_at?: string | null
          last_settlement_at?: string | null
          logo_url?: string | null
          name: string
          phone?: string | null
          plin_number?: string | null
          primary_capability?:
            | Database["public"]["Enums"]["business_primary_capability"]
            | null
          publishes_catalog?: boolean
          qr_url?: string | null
          slug?: string
          tagline?: string | null
          updated_at?: string
          user_id: string
          uses_tindivo_drivers?: boolean
          whatsapp_number?: string | null
          yape_number?: string | null
        }
        Update: {
          accent_color?: string
          accepting_orders_until?: string | null
          accepts_web_delivery?: boolean
          accepts_web_pickup?: boolean
          address?: string | null
          balance_due?: number
          banner_url?: string | null
          block_reason?: string | null
          blocked_for_debt?: boolean
          categoria?: string[] | null
          commission_override_delivery?: number | null
          commission_override_pickup?: number | null
          coordinates_lat?: number | null
          coordinates_lng?: number | null
          created_at?: string
          default_payment_qr_slot?: number
          delivery_fee?: number
          estimated_eta_max?: number
          estimated_eta_min?: number
          featured_title?: string | null
          id?: string
          is_active?: boolean
          is_blocked?: boolean
          last_payment_at?: string | null
          last_settlement_at?: string | null
          logo_url?: string | null
          name?: string
          phone?: string | null
          plin_number?: string | null
          primary_capability?:
            | Database["public"]["Enums"]["business_primary_capability"]
            | null
          publishes_catalog?: boolean
          qr_url?: string | null
          slug?: string
          tagline?: string | null
          updated_at?: string
          user_id?: string
          uses_tindivo_drivers?: boolean
          whatsapp_number?: string | null
          yape_number?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "businesses_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      cash_settlements: {
        Row: {
          business_id: string
          confirmed_amount: number | null
          confirmed_at: string | null
          confirmed_by: string | null
          created_at: string
          delivered_amount: number | null
          delivered_at_ts: string | null
          dispute_note: string | null
          disputed_at: string | null
          driver_id: string
          id: string
          order_count: number
          reported_amount: number | null
          resolution_note: string | null
          resolved_amount: number | null
          resolved_at: string | null
          resolved_by: string | null
          settlement_date: string
          status: Database["public"]["Enums"]["cash_settlement_status"]
          total_cash: number
          updated_at: string
        }
        Insert: {
          business_id: string
          confirmed_amount?: number | null
          confirmed_at?: string | null
          confirmed_by?: string | null
          created_at?: string
          delivered_amount?: number | null
          delivered_at_ts?: string | null
          dispute_note?: string | null
          disputed_at?: string | null
          driver_id: string
          id?: string
          order_count?: number
          reported_amount?: number | null
          resolution_note?: string | null
          resolved_amount?: number | null
          resolved_at?: string | null
          resolved_by?: string | null
          settlement_date: string
          status?: Database["public"]["Enums"]["cash_settlement_status"]
          total_cash?: number
          updated_at?: string
        }
        Update: {
          business_id?: string
          confirmed_amount?: number | null
          confirmed_at?: string | null
          confirmed_by?: string | null
          created_at?: string
          delivered_amount?: number | null
          delivered_at_ts?: string | null
          dispute_note?: string | null
          disputed_at?: string | null
          driver_id?: string
          id?: string
          order_count?: number
          reported_amount?: number | null
          resolution_note?: string | null
          resolved_amount?: number | null
          resolved_at?: string | null
          resolved_by?: string | null
          settlement_date?: string
          status?: Database["public"]["Enums"]["cash_settlement_status"]
          total_cash?: number
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "cash_settlements_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_settlements_confirmed_by_fkey"
            columns: ["confirmed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_settlements_driver_id_fkey"
            columns: ["driver_id"]
            isOneToOne: false
            referencedRelation: "drivers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "cash_settlements_resolved_by_fkey"
            columns: ["resolved_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      courier_order_events: {
        Row: {
          actor_role: string | null
          actor_user_id: string | null
          courier_order_id: string
          created_at: string
          data: Json
          event_type: string
          id: string
        }
        Insert: {
          actor_role?: string | null
          actor_user_id?: string | null
          courier_order_id: string
          created_at?: string
          data?: Json
          event_type: string
          id?: string
        }
        Update: {
          actor_role?: string | null
          actor_user_id?: string | null
          courier_order_id?: string
          created_at?: string
          data?: Json
          event_type?: string
          id?: string
        }
        Relationships: [
          {
            foreignKeyName: "courier_order_events_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "courier_order_events_courier_order_id_fkey"
            columns: ["courier_order_id"]
            isOneToOne: false
            referencedRelation: "courier_orders"
            referencedColumns: ["id"]
          },
        ]
      }
      courier_orders: {
        Row: {
          accepted_at: string | null
          arrived_at: string | null
          cancel_reason:
            | Database["public"]["Enums"]["courier_cancel_reason"]
            | null
          cancelled_at: string | null
          created_at: string
          customer_user_id: string
          delivered_at: string | null
          departed_at: string | null
          departed_dropoff_at: string | null
          destination_lat: number
          destination_lng: number
          destination_name: string
          destination_phone: string | null
          destination_reference_text: string
          directory_business_id: string | null
          distance_m: number | null
          driver_id: string | null
          driver_note: string | null
          fee_amount: number
          id: string
          is_fragile: boolean
          item_description: string
          order_number: number
          origin_lat: number
          origin_lng: number
          origin_name: string
          origin_phone: string | null
          origin_reference_text: string
          payer: Database["public"]["Enums"]["courier_payer"]
          payment_method: string | null
          picked_up_at: string | null
          prepaid_confirmed: boolean
          ready_at: string
          ready_in_min: number
          remittance_confirmed_at: string | null
          remittance_confirmed_by: string | null
          remitted_at: string | null
          requester_name: string
          requester_phone: string
          short_id: string
          status: Database["public"]["Enums"]["courier_status"]
          transport_collected_at: string | null
          updated_at: string
          utm_source: string | null
          weight_confirmed: boolean
        }
        Insert: {
          accepted_at?: string | null
          arrived_at?: string | null
          cancel_reason?:
            | Database["public"]["Enums"]["courier_cancel_reason"]
            | null
          cancelled_at?: string | null
          created_at?: string
          customer_user_id: string
          delivered_at?: string | null
          departed_at?: string | null
          departed_dropoff_at?: string | null
          destination_lat: number
          destination_lng: number
          destination_name: string
          destination_phone?: string | null
          destination_reference_text: string
          directory_business_id?: string | null
          distance_m?: number | null
          driver_id?: string | null
          driver_note?: string | null
          fee_amount: number
          id?: string
          is_fragile?: boolean
          item_description: string
          order_number?: number
          origin_lat: number
          origin_lng: number
          origin_name: string
          origin_phone?: string | null
          origin_reference_text: string
          payer?: Database["public"]["Enums"]["courier_payer"]
          payment_method?: string | null
          picked_up_at?: string | null
          prepaid_confirmed: boolean
          ready_at: string
          ready_in_min?: number
          remittance_confirmed_at?: string | null
          remittance_confirmed_by?: string | null
          remitted_at?: string | null
          requester_name: string
          requester_phone: string
          short_id: string
          status?: Database["public"]["Enums"]["courier_status"]
          transport_collected_at?: string | null
          updated_at?: string
          utm_source?: string | null
          weight_confirmed: boolean
        }
        Update: {
          accepted_at?: string | null
          arrived_at?: string | null
          cancel_reason?:
            | Database["public"]["Enums"]["courier_cancel_reason"]
            | null
          cancelled_at?: string | null
          created_at?: string
          customer_user_id?: string
          delivered_at?: string | null
          departed_at?: string | null
          departed_dropoff_at?: string | null
          destination_lat?: number
          destination_lng?: number
          destination_name?: string
          destination_phone?: string | null
          destination_reference_text?: string
          directory_business_id?: string | null
          distance_m?: number | null
          driver_id?: string | null
          driver_note?: string | null
          fee_amount?: number
          id?: string
          is_fragile?: boolean
          item_description?: string
          order_number?: number
          origin_lat?: number
          origin_lng?: number
          origin_name?: string
          origin_phone?: string | null
          origin_reference_text?: string
          payer?: Database["public"]["Enums"]["courier_payer"]
          payment_method?: string | null
          picked_up_at?: string | null
          prepaid_confirmed?: boolean
          ready_at?: string
          ready_in_min?: number
          remittance_confirmed_at?: string | null
          remittance_confirmed_by?: string | null
          remitted_at?: string | null
          requester_name?: string
          requester_phone?: string
          short_id?: string
          status?: Database["public"]["Enums"]["courier_status"]
          transport_collected_at?: string | null
          updated_at?: string
          utm_source?: string | null
          weight_confirmed?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "courier_orders_customer_user_id_fkey"
            columns: ["customer_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "courier_orders_directory_business_id_fkey"
            columns: ["directory_business_id"]
            isOneToOne: false
            referencedRelation: "directory_businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "courier_orders_driver_id_fkey"
            columns: ["driver_id"]
            isOneToOne: false
            referencedRelation: "drivers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "courier_orders_remittance_confirmed_by_fkey"
            columns: ["remittance_confirmed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      creation_idempotency: {
        Row: {
          created_at: string
          expires_at: string
          key: string
          request_hash: string
          resource_id: string | null
          response: Json
          scope: string
          user_id: string
        }
        Insert: {
          created_at?: string
          expires_at?: string
          key: string
          request_hash: string
          resource_id?: string | null
          response?: Json
          scope: string
          user_id: string
        }
        Update: {
          created_at?: string
          expires_at?: string
          key?: string
          request_hash?: string
          resource_id?: string | null
          response?: Json
          scope?: string
          user_id?: string
        }
        Relationships: []
      }
      customer_addresses: {
        Row: {
          coordinates_lat: number | null
          coordinates_lng: number | null
          created_at: string
          id: string
          is_default: boolean
          label: string
          line: string | null
          location_accuracy_m: number | null
          location_confirmed_at: string | null
          reference: string
          updated_at: string
          user_id: string
        }
        Insert: {
          coordinates_lat?: number | null
          coordinates_lng?: number | null
          created_at?: string
          id?: string
          is_default?: boolean
          label?: string
          line?: string | null
          location_accuracy_m?: number | null
          location_confirmed_at?: string | null
          reference: string
          updated_at?: string
          user_id: string
        }
        Update: {
          coordinates_lat?: number | null
          coordinates_lng?: number | null
          created_at?: string
          id?: string
          is_default?: boolean
          label?: string
          line?: string | null
          location_accuracy_m?: number | null
          location_confirmed_at?: string | null
          reference?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_addresses_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_incidents: {
        Row: {
          created_at: string
          customer_phone: string
          customer_user_id: string | null
          delivery_reference: string | null
          description: string | null
          id: string
          incident_type: Database["public"]["Enums"]["incident_type"]
          is_strike: boolean
          order_id: string | null
          reported_by: string | null
          reported_by_role: string | null
          review_result: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          customer_phone: string
          customer_user_id?: string | null
          delivery_reference?: string | null
          description?: string | null
          id?: string
          incident_type: Database["public"]["Enums"]["incident_type"]
          is_strike?: boolean
          order_id?: string | null
          reported_by?: string | null
          reported_by_role?: string | null
          review_result?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          customer_phone?: string
          customer_user_id?: string | null
          delivery_reference?: string | null
          description?: string | null
          id?: string
          incident_type?: Database["public"]["Enums"]["incident_type"]
          is_strike?: boolean
          order_id?: string | null
          reported_by?: string | null
          reported_by_role?: string | null
          review_result?: string | null
          reviewed_at?: string | null
          reviewed_by?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_incidents_customer_user_id_fkey"
            columns: ["customer_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_incidents_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_incidents_reported_by_fkey"
            columns: ["reported_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_incidents_reviewed_by_fkey"
            columns: ["reviewed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_order_item_modifiers: {
        Row: {
          additional_price_snapshot: number
          created_at: string
          group_name_snapshot: string
          id: string
          item_id: string
          option_name_snapshot: string
        }
        Insert: {
          additional_price_snapshot: number
          created_at?: string
          group_name_snapshot: string
          id?: string
          item_id: string
          option_name_snapshot: string
        }
        Update: {
          additional_price_snapshot?: number
          created_at?: string
          group_name_snapshot?: string
          id?: string
          item_id?: string
          option_name_snapshot?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_order_item_modifiers_item_id_fkey"
            columns: ["item_id"]
            isOneToOne: false
            referencedRelation: "customer_order_items"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_order_items: {
        Row: {
          base_price_snapshot: number
          created_at: string
          id: string
          item_name_snapshot: string
          line_total: number
          menu_item_id: string | null
          note: string | null
          order_id: string
          quantity: number
          unit_price: number
        }
        Insert: {
          base_price_snapshot: number
          created_at?: string
          id?: string
          item_name_snapshot: string
          line_total: number
          menu_item_id?: string | null
          note?: string | null
          order_id: string
          quantity?: number
          unit_price: number
        }
        Update: {
          base_price_snapshot?: number
          created_at?: string
          id?: string
          item_name_snapshot?: string
          line_total?: number
          menu_item_id?: string | null
          note?: string | null
          order_id?: string
          quantity?: number
          unit_price?: number
        }
        Relationships: [
          {
            foreignKeyName: "customer_order_items_menu_item_id_fkey"
            columns: ["menu_item_id"]
            isOneToOne: false
            referencedRelation: "menu_items"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_order_items_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_otp_attempts: {
        Row: {
          id: string
          phone: string
          sent_at: string
          user_id: string
        }
        Insert: {
          id?: string
          phone: string
          sent_at?: string
          user_id: string
        }
        Update: {
          id?: string
          phone?: string
          sent_at?: string
          user_id?: string
        }
        Relationships: []
      }
      customer_profiles: {
        Row: {
          blocked_until: string | null
          contraentrega_blocked: boolean
          created_at: string
          default_address: string | null
          default_coordinates_lat: number | null
          default_coordinates_lng: number | null
          default_location_accuracy_m: number | null
          default_reference: string | null
          full_name: string
          phone: string | null
          phone_verified_at: string | null
          strikes: number
          updated_at: string
          user_id: string
        }
        Insert: {
          blocked_until?: string | null
          contraentrega_blocked?: boolean
          created_at?: string
          default_address?: string | null
          default_coordinates_lat?: number | null
          default_coordinates_lng?: number | null
          default_location_accuracy_m?: number | null
          default_reference?: string | null
          full_name: string
          phone?: string | null
          phone_verified_at?: string | null
          strikes?: number
          updated_at?: string
          user_id: string
        }
        Update: {
          blocked_until?: string | null
          contraentrega_blocked?: boolean
          created_at?: string
          default_address?: string | null
          default_coordinates_lat?: number | null
          default_coordinates_lng?: number | null
          default_location_accuracy_m?: number | null
          default_reference?: string | null
          full_name?: string
          phone?: string | null
          phone_verified_at?: string | null
          strikes?: number
          updated_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_profiles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_security_notices: {
        Row: {
          created_at: string
          id: string
          kind: string
          phone_last3: string
          seen_at: string | null
          user_id: string
        }
        Insert: {
          created_at?: string
          id?: string
          kind: string
          phone_last3: string
          seen_at?: string | null
          user_id: string
        }
        Update: {
          created_at?: string
          id?: string
          kind?: string
          phone_last3?: string
          seen_at?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "customer_security_notices_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      customer_strikes: {
        Row: {
          created_at: string
          customer_user_id: string | null
          delivery_coordinates_lat: number | null
          delivery_coordinates_lng: number | null
          delivery_reference: string | null
          id: string
          order_id: string | null
          phone: string
          reason: string
          reported_by: string | null
        }
        Insert: {
          created_at?: string
          customer_user_id?: string | null
          delivery_coordinates_lat?: number | null
          delivery_coordinates_lng?: number | null
          delivery_reference?: string | null
          id?: string
          order_id?: string | null
          phone: string
          reason?: string
          reported_by?: string | null
        }
        Update: {
          created_at?: string
          customer_user_id?: string | null
          delivery_coordinates_lat?: number | null
          delivery_coordinates_lng?: number | null
          delivery_reference?: string | null
          id?: string
          order_id?: string | null
          phone?: string
          reason?: string
          reported_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "customer_strikes_customer_user_id_fkey"
            columns: ["customer_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_strikes_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "customer_strikes_reported_by_fkey"
            columns: ["reported_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      delivery_zones: {
        Row: {
          active: boolean
          created_at: string
          id: string
          kind: string
          name: string
          polygon: Json
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          active?: boolean
          created_at?: string
          id?: string
          kind?: string
          name: string
          polygon: Json
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          active?: boolean
          created_at?: string
          id?: string
          kind?: string
          name?: string
          polygon?: Json
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "delivery_zones_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      directory_businesses: {
        Row: {
          category: Database["public"]["Enums"]["directory_business_category"]
          closes_at: string | null
          courier_enabled: boolean
          cover_photo_url: string | null
          created_at: string
          has_menu_in_tindivo: boolean
          id: string
          is_partner: boolean
          last_verified_at: string | null
          lat: number
          lng: number
          name: string
          opens_at: string | null
          partner_business_id: string | null
          phone: string | null
          reference_text: string
          updated_at: string
          updated_by: string | null
          visible_on_map: boolean
          whatsapp: string | null
          works_with_zorritos: boolean
        }
        Insert: {
          category: Database["public"]["Enums"]["directory_business_category"]
          closes_at?: string | null
          courier_enabled?: boolean
          cover_photo_url?: string | null
          created_at?: string
          has_menu_in_tindivo?: boolean
          id?: string
          is_partner?: boolean
          last_verified_at?: string | null
          lat: number
          lng: number
          name: string
          opens_at?: string | null
          partner_business_id?: string | null
          phone?: string | null
          reference_text: string
          updated_at?: string
          updated_by?: string | null
          visible_on_map?: boolean
          whatsapp?: string | null
          works_with_zorritos?: boolean
        }
        Update: {
          category?: Database["public"]["Enums"]["directory_business_category"]
          closes_at?: string | null
          courier_enabled?: boolean
          cover_photo_url?: string | null
          created_at?: string
          has_menu_in_tindivo?: boolean
          id?: string
          is_partner?: boolean
          last_verified_at?: string | null
          lat?: number
          lng?: number
          name?: string
          opens_at?: string | null
          partner_business_id?: string | null
          phone?: string | null
          reference_text?: string
          updated_at?: string
          updated_by?: string | null
          visible_on_map?: boolean
          whatsapp?: string | null
          works_with_zorritos?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "directory_businesses_partner_business_id_fkey"
            columns: ["partner_business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "directory_businesses_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      domain_events: {
        Row: {
          aggregate_id: string
          aggregate_type: string
          event_type: string
          id: string
          last_error: string | null
          metadata: Json
          occurred_at: string
          payload: Json
          published_at: string | null
          push_attempts: number
          push_claimed_at: string | null
          push_dead_at: string | null
          push_done_at: string | null
          push_last_dispatch_at: string | null
          retry_count: number
        }
        Insert: {
          aggregate_id: string
          aggregate_type: string
          event_type: string
          id?: string
          last_error?: string | null
          metadata?: Json
          occurred_at?: string
          payload: Json
          published_at?: string | null
          push_attempts?: number
          push_claimed_at?: string | null
          push_dead_at?: string | null
          push_done_at?: string | null
          push_last_dispatch_at?: string | null
          retry_count?: number
        }
        Update: {
          aggregate_id?: string
          aggregate_type?: string
          event_type?: string
          id?: string
          last_error?: string | null
          metadata?: Json
          occurred_at?: string
          payload?: Json
          published_at?: string | null
          push_attempts?: number
          push_claimed_at?: string | null
          push_dead_at?: string | null
          push_done_at?: string | null
          push_last_dispatch_at?: string | null
          retry_count?: number
        }
        Relationships: []
      }
      driver_availability: {
        Row: {
          driver_id: string
          is_available: boolean
          last_seen_at: string | null
          shift_started_at: string | null
          updated_at: string
        }
        Insert: {
          driver_id: string
          is_available?: boolean
          last_seen_at?: string | null
          shift_started_at?: string | null
          updated_at?: string
        }
        Update: {
          driver_id?: string
          is_available?: boolean
          last_seen_at?: string | null
          shift_started_at?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "driver_availability_driver_id_fkey"
            columns: ["driver_id"]
            isOneToOne: true
            referencedRelation: "drivers"
            referencedColumns: ["id"]
          },
        ]
      }
      driver_restaurants: {
        Row: {
          business_id: string
          driver_id: string
          granted_at: string
          granted_by: string | null
        }
        Insert: {
          business_id: string
          driver_id: string
          granted_at?: string
          granted_by?: string | null
        }
        Update: {
          business_id?: string
          driver_id?: string
          granted_at?: string
          granted_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "driver_restaurants_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "driver_restaurants_driver_id_fkey"
            columns: ["driver_id"]
            isOneToOne: false
            referencedRelation: "drivers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "driver_restaurants_granted_by_fkey"
            columns: ["granted_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      drivers: {
        Row: {
          created_at: string
          full_name: string
          id: string
          is_active: boolean
          license_plate: string | null
          operating_days: string[]
          phone: string
          shift_end: string
          shift_start: string
          updated_at: string
          user_id: string
          vehicle_type: Database["public"]["Enums"]["vehicle_type"]
        }
        Insert: {
          created_at?: string
          full_name: string
          id?: string
          is_active?: boolean
          license_plate?: string | null
          operating_days?: string[]
          phone: string
          shift_end?: string
          shift_start?: string
          updated_at?: string
          user_id: string
          vehicle_type?: Database["public"]["Enums"]["vehicle_type"]
        }
        Update: {
          created_at?: string
          full_name?: string
          id?: string
          is_active?: boolean
          license_plate?: string | null
          operating_days?: string[]
          phone?: string
          shift_end?: string
          shift_start?: string
          updated_at?: string
          user_id?: string
          vehicle_type?: Database["public"]["Enums"]["vehicle_type"]
        }
        Relationships: [
          {
            foreignKeyName: "drivers_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: true
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      fraud_coverage_claims: {
        Row: {
          amount: number
          business_id: string
          created_at: string
          created_by: string | null
          evidence_url: string | null
          id: string
          order_id: string
          reason: string
          resolution_note: string | null
          resolved_at: string | null
          resolved_by: string | null
          status: Database["public"]["Enums"]["fraud_claim_status"]
          updated_at: string
        }
        Insert: {
          amount: number
          business_id: string
          created_at?: string
          created_by?: string | null
          evidence_url?: string | null
          id?: string
          order_id: string
          reason: string
          resolution_note?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: Database["public"]["Enums"]["fraud_claim_status"]
          updated_at?: string
        }
        Update: {
          amount?: number
          business_id?: string
          created_at?: string
          created_by?: string | null
          evidence_url?: string | null
          id?: string
          order_id?: string
          reason?: string
          resolution_note?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: Database["public"]["Enums"]["fraud_claim_status"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "fraud_coverage_claims_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fraud_coverage_claims_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fraud_coverage_claims_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "fraud_coverage_claims_resolved_by_fkey"
            columns: ["resolved_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      idempotency_keys: {
        Row: {
          created_at: string
          expires_at: string
          key: string
          request_hash: string
          response_body: Json | null
          response_status: number | null
          scope: string
          status: string
          user_id: string
        }
        Insert: {
          created_at?: string
          expires_at?: string
          key: string
          request_hash: string
          response_body?: Json | null
          response_status?: number | null
          scope: string
          status?: string
          user_id: string
        }
        Update: {
          created_at?: string
          expires_at?: string
          key?: string
          request_hash?: string
          response_body?: Json | null
          response_status?: number | null
          scope?: string
          status?: string
          user_id?: string
        }
        Relationships: []
      }
      map_landmarks: {
        Row: {
          active: boolean
          category: Database["public"]["Enums"]["map_landmark_category"]
          created_at: string
          id: string
          lat: number
          lng: number
          name: string
          updated_at: string
          updated_by: string | null
        }
        Insert: {
          active?: boolean
          category: Database["public"]["Enums"]["map_landmark_category"]
          created_at?: string
          id?: string
          lat: number
          lng: number
          name: string
          updated_at?: string
          updated_by?: string | null
        }
        Update: {
          active?: boolean
          category?: Database["public"]["Enums"]["map_landmark_category"]
          created_at?: string
          id?: string
          lat?: number
          lng?: number
          name?: string
          updated_at?: string
          updated_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "map_landmarks_updated_by_fkey"
            columns: ["updated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      menu_categories: {
        Row: {
          blurb: string | null
          business_id: string
          created_at: string
          display_order: number
          id: string
          is_active: boolean
          name: string
          updated_at: string
        }
        Insert: {
          blurb?: string | null
          business_id: string
          created_at?: string
          display_order?: number
          id?: string
          is_active?: boolean
          name: string
          updated_at?: string
        }
        Update: {
          blurb?: string | null
          business_id?: string
          created_at?: string
          display_order?: number
          id?: string
          is_active?: boolean
          name?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "menu_categories_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      menu_item_modifier_groups: {
        Row: {
          display_order: number
          group_id: string
          item_id: string
        }
        Insert: {
          display_order?: number
          group_id: string
          item_id: string
        }
        Update: {
          display_order?: number
          group_id?: string
          item_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "menu_item_modifier_groups_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "menu_modifier_groups"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "menu_item_modifier_groups_item_id_fkey"
            columns: ["item_id"]
            isOneToOne: false
            referencedRelation: "menu_items"
            referencedColumns: ["id"]
          },
        ]
      }
      menu_items: {
        Row: {
          available_days: number[] | null
          available_from: string | null
          available_to: string | null
          badges: string[]
          base_price: number
          business_id: string
          category_id: string
          created_at: string
          deleted_at: string | null
          description: string | null
          display_order: number
          free_delivery_days: number[] | null
          free_delivery_until: string | null
          id: string
          image_hue: number | null
          image_url: string | null
          is_available: boolean
          is_compact: boolean
          is_featured: boolean
          name: string
          thumbnail_url: string | null
          updated_at: string
        }
        Insert: {
          available_days?: number[] | null
          available_from?: string | null
          available_to?: string | null
          badges?: string[]
          base_price: number
          business_id: string
          category_id: string
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          display_order?: number
          free_delivery_days?: number[] | null
          free_delivery_until?: string | null
          id?: string
          image_hue?: number | null
          image_url?: string | null
          is_available?: boolean
          is_compact?: boolean
          is_featured?: boolean
          name: string
          thumbnail_url?: string | null
          updated_at?: string
        }
        Update: {
          available_days?: number[] | null
          available_from?: string | null
          available_to?: string | null
          badges?: string[]
          base_price?: number
          business_id?: string
          category_id?: string
          created_at?: string
          deleted_at?: string | null
          description?: string | null
          display_order?: number
          free_delivery_days?: number[] | null
          free_delivery_until?: string | null
          id?: string
          image_hue?: number | null
          image_url?: string | null
          is_available?: boolean
          is_compact?: boolean
          is_featured?: boolean
          name?: string
          thumbnail_url?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "menu_items_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "menu_items_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "menu_categories"
            referencedColumns: ["id"]
          },
        ]
      }
      menu_modifier_groups: {
        Row: {
          business_id: string
          created_at: string
          display_order: number
          id: string
          is_library: boolean
          is_required: boolean
          max_selections: number | null
          min_selections: number
          name: string
          price_display: string
          selection_type: string
          updated_at: string
        }
        Insert: {
          business_id: string
          created_at?: string
          display_order?: number
          id?: string
          is_library?: boolean
          is_required?: boolean
          max_selections?: number | null
          min_selections?: number
          name: string
          price_display?: string
          selection_type: string
          updated_at?: string
        }
        Update: {
          business_id?: string
          created_at?: string
          display_order?: number
          id?: string
          is_library?: boolean
          is_required?: boolean
          max_selections?: number | null
          min_selections?: number
          name?: string
          price_display?: string
          selection_type?: string
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "menu_modifier_groups_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
        ]
      }
      menu_modifier_options: {
        Row: {
          additional_price: number
          created_at: string
          description: string | null
          display_order: number
          group_id: string
          id: string
          is_available: boolean
          name: string
        }
        Insert: {
          additional_price?: number
          created_at?: string
          description?: string | null
          display_order?: number
          group_id: string
          id?: string
          is_available?: boolean
          name: string
        }
        Update: {
          additional_price?: number
          created_at?: string
          description?: string | null
          display_order?: number
          group_id?: string
          id?: string
          is_available?: boolean
          name?: string
        }
        Relationships: [
          {
            foreignKeyName: "menu_modifier_options_group_id_fkey"
            columns: ["group_id"]
            isOneToOne: false
            referencedRelation: "menu_modifier_groups"
            referencedColumns: ["id"]
          },
        ]
      }
      migration_preimages: {
        Row: {
          captured_at: string
          existed: boolean
          item: string
          migration: string
          value: Json | null
        }
        Insert: {
          captured_at?: string
          existed: boolean
          item: string
          migration: string
          value?: Json | null
        }
        Update: {
          captured_at?: string
          existed?: boolean
          item?: string
          migration?: string
          value?: Json | null
        }
        Relationships: []
      }
      ops_alert_throttle: {
        Row: {
          kind: string
          last_sent_at: string
        }
        Insert: {
          kind: string
          last_sent_at?: string
        }
        Update: {
          kind?: string
          last_sent_at?: string
        }
        Relationships: []
      }
      order_assignment_rejections: {
        Row: {
          driver_id: string
          expires_at: string
          id: string
          order_id: string
          reason: string | null
          rejected_at: string
        }
        Insert: {
          driver_id: string
          expires_at?: string
          id?: string
          order_id: string
          reason?: string | null
          rejected_at?: string
        }
        Update: {
          driver_id?: string
          expires_at?: string
          id?: string
          order_id?: string
          reason?: string | null
          rejected_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_assignment_rejections_driver_id_fkey"
            columns: ["driver_id"]
            isOneToOne: false
            referencedRelation: "drivers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_assignment_rejections_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_event_log: {
        Row: {
          actor_role: string | null
          actor_user_id: string | null
          created_at: string
          data: Json
          event_type: string
          id: string
          order_id: string
        }
        Insert: {
          actor_role?: string | null
          actor_user_id?: string | null
          created_at?: string
          data?: Json
          event_type: string
          id?: string
          order_id: string
        }
        Update: {
          actor_role?: string | null
          actor_user_id?: string | null
          created_at?: string
          data?: Json
          event_type?: string
          id?: string
          order_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_event_log_actor_user_id_fkey"
            columns: ["actor_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_event_log_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_review_dismissals: {
        Row: {
          customer_user_id: string
          dismissed_at: string
          order_id: string
        }
        Insert: {
          customer_user_id: string
          dismissed_at?: string
          order_id: string
        }
        Update: {
          customer_user_id?: string
          dismissed_at?: string
          order_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_review_dismissals_customer_user_id_fkey"
            columns: ["customer_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_review_dismissals_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_reviews: {
        Row: {
          business_id: string
          comment: string | null
          created_at: string
          customer_user_id: string | null
          driver_id: string | null
          id: string
          order_id: string
          rating: number
          tags: string[]
        }
        Insert: {
          business_id: string
          comment?: string | null
          created_at?: string
          customer_user_id?: string | null
          driver_id?: string | null
          id?: string
          order_id: string
          rating: number
          tags?: string[]
        }
        Update: {
          business_id?: string
          comment?: string | null
          created_at?: string
          customer_user_id?: string | null
          driver_id?: string | null
          id?: string
          order_id?: string
          rating?: number
          tags?: string[]
        }
        Relationships: [
          {
            foreignKeyName: "order_reviews_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_reviews_customer_user_id_fkey"
            columns: ["customer_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_reviews_driver_id_fkey"
            columns: ["driver_id"]
            isOneToOne: false
            referencedRelation: "drivers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_reviews_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: true
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_status_history: {
        Row: {
          changed_at: string
          changed_by: string | null
          id: string
          notes: string | null
          order_id: string
          status: Database["public"]["Enums"]["order_status"]
        }
        Insert: {
          changed_at?: string
          changed_by?: string | null
          id?: string
          notes?: string | null
          order_id: string
          status: Database["public"]["Enums"]["order_status"]
        }
        Update: {
          changed_at?: string
          changed_by?: string | null
          id?: string
          notes?: string | null
          order_id?: string
          status?: Database["public"]["Enums"]["order_status"]
        }
        Relationships: [
          {
            foreignKeyName: "order_status_history_changed_by_fkey"
            columns: ["changed_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_status_history_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      order_transfer_requests: {
        Row: {
          created_at: string
          expires_at: string | null
          from_driver_id: string
          id: string
          order_id: string
          reason: string | null
          resolved_at: string | null
          status: Database["public"]["Enums"]["transfer_request_status"]
          to_driver_id: string
        }
        Insert: {
          created_at?: string
          expires_at?: string | null
          from_driver_id: string
          id?: string
          order_id: string
          reason?: string | null
          resolved_at?: string | null
          status?: Database["public"]["Enums"]["transfer_request_status"]
          to_driver_id: string
        }
        Update: {
          created_at?: string
          expires_at?: string | null
          from_driver_id?: string
          id?: string
          order_id?: string
          reason?: string | null
          resolved_at?: string | null
          status?: Database["public"]["Enums"]["transfer_request_status"]
          to_driver_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "order_transfer_requests_from_driver_id_fkey"
            columns: ["from_driver_id"]
            isOneToOne: false
            referencedRelation: "drivers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_transfer_requests_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "order_transfer_requests_to_driver_id_fkey"
            columns: ["to_driver_id"]
            isOneToOne: false
            referencedRelation: "drivers"
            referencedColumns: ["id"]
          },
        ]
      }
      orders: {
        Row: {
          address_directory_id: string | null
          appears_in_queue_at: string | null
          arrived_at_customer_accuracy_m: number | null
          arrived_at_customer_at: string | null
          arrived_at_customer_lat: number | null
          arrived_at_customer_lng: number | null
          assigned_at: string | null
          awaiting_payment_at: string | null
          business_id: string
          business_notes: string | null
          cancel_note: string | null
          cancel_reason: Database["public"]["Enums"]["cancel_reason"] | null
          cancel_reason_detail: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          cash_amount: number | null
          cash_owed_at_delivery: number | null
          cash_settlement_id: string | null
          change_advanced: number | null
          change_to_give: number | null
          client_pays_with: number | null
          client_platform: string | null
          commission_amount: number | null
          comprobante_prepago_url: string | null
          confirmed_at: string | null
          created_at: string
          customer_gps_accuracy_m: number | null
          customer_gps_distance_to_center_km: number | null
          customer_gps_lat: number | null
          customer_gps_lng: number | null
          customer_gps_method: string | null
          customer_gps_validated_at: string | null
          customer_name: string | null
          customer_notes: string | null
          customer_phone: string | null
          customer_user_id: string | null
          delivered_at: string | null
          delivery_address: string | null
          delivery_coordinates_accuracy_m: number | null
          delivery_coordinates_lat: number | null
          delivery_coordinates_lng: number | null
          delivery_distance_band:
            | Database["public"]["Enums"]["distance_band"]
            | null
          delivery_fee: number
          delivery_fee_charged: number | null
          delivery_fee_source: string | null
          delivery_location_confirmed_at: string | null
          delivery_maps_url: string | null
          delivery_method: Database["public"]["Enums"]["delivery_method"]
          delivery_reference: string | null
          driver_id: string | null
          driver_notes: string | null
          estimated_ready_at: string | null
          heading_at: string | null
          id: string
          is_manual: boolean | null
          occupancy_slots: number
          order_amount: number
          order_number: number
          payment_intent: Database["public"]["Enums"]["payment_intent"]
          payment_proof_status: string | null
          payment_real: Database["public"]["Enums"]["payment_real"] | null
          payment_verified_at: string | null
          payment_verified_by: string | null
          pending_acceptance_at: string | null
          picked_up_at: string | null
          pickup_timing: string | null
          prep_extended_at: string | null
          prep_extension_count: number
          prep_time_minutes: number | null
          preparing_at: string | null
          proof_attempt: number
          queue_notified_at: string | null
          ready_early_at: string | null
          ready_early_used: boolean
          ready_for_pickup_at: string | null
          rejected_at: string | null
          rejected_by: string | null
          rejection_reason_code: string | null
          rejection_reason_text: string | null
          requires_validation: boolean
          risk_flags: Json
          short_id: string
          source: Database["public"]["Enums"]["order_source"]
          status: Database["public"]["Enums"]["order_status"]
          tindivo_commission: number | null
          tracking_link_sent_at: string | null
          tracking_link_sent_by: string | null
          updated_at: string
          urgent_since: string | null
          validated_at: string | null
          validated_by: string | null
          validating_at: string | null
          validation_context: string | null
          validation_reason_code: string | null
          validation_result: string | null
          waiting_at_restaurant_at: string | null
          waiting_driver_at: string | null
          yape_amount: number | null
          yape_confirmed: boolean
        }
        Insert: {
          address_directory_id?: string | null
          appears_in_queue_at?: string | null
          arrived_at_customer_accuracy_m?: number | null
          arrived_at_customer_at?: string | null
          arrived_at_customer_lat?: number | null
          arrived_at_customer_lng?: number | null
          assigned_at?: string | null
          awaiting_payment_at?: string | null
          business_id: string
          business_notes?: string | null
          cancel_note?: string | null
          cancel_reason?: Database["public"]["Enums"]["cancel_reason"] | null
          cancel_reason_detail?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          cash_amount?: number | null
          cash_owed_at_delivery?: number | null
          cash_settlement_id?: string | null
          change_advanced?: number | null
          change_to_give?: number | null
          client_pays_with?: number | null
          client_platform?: string | null
          commission_amount?: number | null
          comprobante_prepago_url?: string | null
          confirmed_at?: string | null
          created_at?: string
          customer_gps_accuracy_m?: number | null
          customer_gps_distance_to_center_km?: number | null
          customer_gps_lat?: number | null
          customer_gps_lng?: number | null
          customer_gps_method?: string | null
          customer_gps_validated_at?: string | null
          customer_name?: string | null
          customer_notes?: string | null
          customer_phone?: string | null
          customer_user_id?: string | null
          delivered_at?: string | null
          delivery_address?: string | null
          delivery_coordinates_accuracy_m?: number | null
          delivery_coordinates_lat?: number | null
          delivery_coordinates_lng?: number | null
          delivery_distance_band?:
            | Database["public"]["Enums"]["distance_band"]
            | null
          delivery_fee: number
          delivery_fee_charged?: number | null
          delivery_fee_source?: string | null
          delivery_location_confirmed_at?: string | null
          delivery_maps_url?: string | null
          delivery_method?: Database["public"]["Enums"]["delivery_method"]
          delivery_reference?: string | null
          driver_id?: string | null
          driver_notes?: string | null
          estimated_ready_at?: string | null
          heading_at?: string | null
          id?: string
          is_manual?: boolean | null
          occupancy_slots?: number
          order_amount: number
          order_number?: number
          payment_intent: Database["public"]["Enums"]["payment_intent"]
          payment_proof_status?: string | null
          payment_real?: Database["public"]["Enums"]["payment_real"] | null
          payment_verified_at?: string | null
          payment_verified_by?: string | null
          pending_acceptance_at?: string | null
          picked_up_at?: string | null
          pickup_timing?: string | null
          prep_extended_at?: string | null
          prep_extension_count?: number
          prep_time_minutes?: number | null
          preparing_at?: string | null
          proof_attempt?: number
          queue_notified_at?: string | null
          ready_early_at?: string | null
          ready_early_used?: boolean
          ready_for_pickup_at?: string | null
          rejected_at?: string | null
          rejected_by?: string | null
          rejection_reason_code?: string | null
          rejection_reason_text?: string | null
          requires_validation?: boolean
          risk_flags?: Json
          short_id: string
          source?: Database["public"]["Enums"]["order_source"]
          status?: Database["public"]["Enums"]["order_status"]
          tindivo_commission?: number | null
          tracking_link_sent_at?: string | null
          tracking_link_sent_by?: string | null
          updated_at?: string
          urgent_since?: string | null
          validated_at?: string | null
          validated_by?: string | null
          validating_at?: string | null
          validation_context?: string | null
          validation_reason_code?: string | null
          validation_result?: string | null
          waiting_at_restaurant_at?: string | null
          waiting_driver_at?: string | null
          yape_amount?: number | null
          yape_confirmed?: boolean
        }
        Update: {
          address_directory_id?: string | null
          appears_in_queue_at?: string | null
          arrived_at_customer_accuracy_m?: number | null
          arrived_at_customer_at?: string | null
          arrived_at_customer_lat?: number | null
          arrived_at_customer_lng?: number | null
          assigned_at?: string | null
          awaiting_payment_at?: string | null
          business_id?: string
          business_notes?: string | null
          cancel_note?: string | null
          cancel_reason?: Database["public"]["Enums"]["cancel_reason"] | null
          cancel_reason_detail?: string | null
          cancelled_at?: string | null
          cancelled_by?: string | null
          cash_amount?: number | null
          cash_owed_at_delivery?: number | null
          cash_settlement_id?: string | null
          change_advanced?: number | null
          change_to_give?: number | null
          client_pays_with?: number | null
          client_platform?: string | null
          commission_amount?: number | null
          comprobante_prepago_url?: string | null
          confirmed_at?: string | null
          created_at?: string
          customer_gps_accuracy_m?: number | null
          customer_gps_distance_to_center_km?: number | null
          customer_gps_lat?: number | null
          customer_gps_lng?: number | null
          customer_gps_method?: string | null
          customer_gps_validated_at?: string | null
          customer_name?: string | null
          customer_notes?: string | null
          customer_phone?: string | null
          customer_user_id?: string | null
          delivered_at?: string | null
          delivery_address?: string | null
          delivery_coordinates_accuracy_m?: number | null
          delivery_coordinates_lat?: number | null
          delivery_coordinates_lng?: number | null
          delivery_distance_band?:
            | Database["public"]["Enums"]["distance_band"]
            | null
          delivery_fee?: number
          delivery_fee_charged?: number | null
          delivery_fee_source?: string | null
          delivery_location_confirmed_at?: string | null
          delivery_maps_url?: string | null
          delivery_method?: Database["public"]["Enums"]["delivery_method"]
          delivery_reference?: string | null
          driver_id?: string | null
          driver_notes?: string | null
          estimated_ready_at?: string | null
          heading_at?: string | null
          id?: string
          is_manual?: boolean | null
          occupancy_slots?: number
          order_amount?: number
          order_number?: number
          payment_intent?: Database["public"]["Enums"]["payment_intent"]
          payment_proof_status?: string | null
          payment_real?: Database["public"]["Enums"]["payment_real"] | null
          payment_verified_at?: string | null
          payment_verified_by?: string | null
          pending_acceptance_at?: string | null
          picked_up_at?: string | null
          pickup_timing?: string | null
          prep_extended_at?: string | null
          prep_extension_count?: number
          prep_time_minutes?: number | null
          preparing_at?: string | null
          proof_attempt?: number
          queue_notified_at?: string | null
          ready_early_at?: string | null
          ready_early_used?: boolean
          ready_for_pickup_at?: string | null
          rejected_at?: string | null
          rejected_by?: string | null
          rejection_reason_code?: string | null
          rejection_reason_text?: string | null
          requires_validation?: boolean
          risk_flags?: Json
          short_id?: string
          source?: Database["public"]["Enums"]["order_source"]
          status?: Database["public"]["Enums"]["order_status"]
          tindivo_commission?: number | null
          tracking_link_sent_at?: string | null
          tracking_link_sent_by?: string | null
          updated_at?: string
          urgent_since?: string | null
          validated_at?: string | null
          validated_by?: string | null
          validating_at?: string | null
          validation_context?: string | null
          validation_reason_code?: string | null
          validation_result?: string | null
          waiting_at_restaurant_at?: string | null
          waiting_driver_at?: string | null
          yape_amount?: number | null
          yape_confirmed?: boolean
        }
        Relationships: [
          {
            foreignKeyName: "orders_address_directory_id_fkey"
            columns: ["address_directory_id"]
            isOneToOne: false
            referencedRelation: "address_directory"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_cancelled_by_fkey"
            columns: ["cancelled_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_cash_settlement_id_fkey"
            columns: ["cash_settlement_id"]
            isOneToOne: false
            referencedRelation: "cash_settlements"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_customer_user_id_fkey"
            columns: ["customer_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_driver_id_fkey"
            columns: ["driver_id"]
            isOneToOne: false
            referencedRelation: "drivers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_payment_verified_by_fkey"
            columns: ["payment_verified_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_rejected_by_fkey"
            columns: ["rejected_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_tracking_link_sent_by_fkey"
            columns: ["tracking_link_sent_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "orders_validated_by_fkey"
            columns: ["validated_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      outbox_events: {
        Row: {
          attempts: number
          created_at: string
          event_id: string
          event_type: string
          id: string
          last_error: string | null
          next_attempt_at: string | null
          payload: Json
          processed_at: string | null
          status: string
        }
        Insert: {
          attempts?: number
          created_at?: string
          event_id: string
          event_type: string
          id?: string
          last_error?: string | null
          next_attempt_at?: string | null
          payload: Json
          processed_at?: string | null
          status?: string
        }
        Update: {
          attempts?: number
          created_at?: string
          event_id?: string
          event_type?: string
          id?: string
          last_error?: string | null
          next_attempt_at?: string | null
          payload?: Json
          processed_at?: string | null
          status?: string
        }
        Relationships: []
      }
      phone_assignments: {
        Row: {
          end_reason: string | null
          ended_at: string | null
          id: string
          phone: string
          start_reason: string
          started_at: string
          user_id: string
        }
        Insert: {
          end_reason?: string | null
          ended_at?: string | null
          id?: string
          phone: string
          start_reason: string
          started_at?: string
          user_id: string
        }
        Update: {
          end_reason?: string | null
          ended_at?: string | null
          id?: string
          phone?: string
          start_reason?: string
          started_at?: string
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "phone_assignments_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      phone_restrictions: {
        Row: {
          created_at: string
          id: string
          kind: string
          lift_reason: string | null
          lifted_at: string | null
          lifted_by: string | null
          phone: string
          source: string
          source_user_id: string | null
          until: string | null
        }
        Insert: {
          created_at?: string
          id?: string
          kind: string
          lift_reason?: string | null
          lifted_at?: string | null
          lifted_by?: string | null
          phone: string
          source: string
          source_user_id?: string | null
          until?: string | null
        }
        Update: {
          created_at?: string
          id?: string
          kind?: string
          lift_reason?: string | null
          lifted_at?: string | null
          lifted_by?: string | null
          phone?: string
          source?: string
          source_user_id?: string | null
          until?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "phone_restrictions_lifted_by_fkey"
            columns: ["lifted_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "phone_restrictions_source_user_id_fkey"
            columns: ["source_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      phone_transfer_challenges: {
        Row: {
          assignment_id: string
          consumed_at: string | null
          created_at: string
          expires_at: string
          id: string
          phone: string
          result_assignment_id: string | null
          user_id: string
        }
        Insert: {
          assignment_id: string
          consumed_at?: string | null
          created_at?: string
          expires_at?: string
          id?: string
          phone: string
          result_assignment_id?: string | null
          user_id: string
        }
        Update: {
          assignment_id?: string
          consumed_at?: string | null
          created_at?: string
          expires_at?: string
          id?: string
          phone?: string
          result_assignment_id?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "phone_transfer_challenges_assignment_id_fkey"
            columns: ["assignment_id"]
            isOneToOne: false
            referencedRelation: "phone_assignments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "phone_transfer_challenges_result_assignment_id_fkey"
            columns: ["result_assignment_id"]
            isOneToOne: false
            referencedRelation: "phone_assignments"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "phone_transfer_challenges_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      promo_redemptions: {
        Row: {
          customer_user_id: string
          distance_band: Database["public"]["Enums"]["distance_band"] | null
          had_delivery_history: boolean
          id: string
          order_id: string
          prior_delivered_count: number
          promo_code: string
          redeemed_at: string | null
          released_at: string | null
          reserved_at: string
          status: string
          verified_phone: string
          waived_amount: number
        }
        Insert: {
          customer_user_id: string
          distance_band?: Database["public"]["Enums"]["distance_band"] | null
          had_delivery_history: boolean
          id?: string
          order_id: string
          prior_delivered_count: number
          promo_code: string
          redeemed_at?: string | null
          released_at?: string | null
          reserved_at?: string
          status?: string
          verified_phone: string
          waived_amount: number
        }
        Update: {
          customer_user_id?: string
          distance_band?: Database["public"]["Enums"]["distance_band"] | null
          had_delivery_history?: boolean
          id?: string
          order_id?: string
          prior_delivered_count?: number
          promo_code?: string
          redeemed_at?: string | null
          released_at?: string | null
          reserved_at?: string
          status?: string
          verified_phone?: string
          waived_amount?: number
        }
        Relationships: [
          {
            foreignKeyName: "promo_redemptions_customer_user_id_fkey"
            columns: ["customer_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "promo_redemptions_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
        ]
      }
      push_delivery_log: {
        Row: {
          at: string
          channel: string
          device_id: string | null
          error_code: number | null
          error_message: string | null
          event_type: string
          id: string
          status: string
          subscription_id: string | null
        }
        Insert: {
          at?: string
          channel?: string
          device_id?: string | null
          error_code?: number | null
          error_message?: string | null
          event_type: string
          id?: string
          status: string
          subscription_id?: string | null
        }
        Update: {
          at?: string
          channel?: string
          device_id?: string | null
          error_code?: number | null
          error_message?: string | null
          event_type?: string
          id?: string
          status?: string
          subscription_id?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "push_delivery_log_device_id_fkey"
            columns: ["device_id"]
            isOneToOne: false
            referencedRelation: "push_devices"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "push_delivery_log_subscription_id_fkey"
            columns: ["subscription_id"]
            isOneToOne: false
            referencedRelation: "push_subscriptions"
            referencedColumns: ["id"]
          },
        ]
      }
      push_devices: {
        Row: {
          app: string
          app_version: string
          created_at: string
          device_model: string | null
          disabled_at: string | null
          disabled_reason: string | null
          environment: string
          failure_count: number
          id: string
          install_id: string
          last_failed_at: string | null
          last_seen_at: string
          last_successful_at: string | null
          locale: string | null
          notifications_enabled: boolean
          os_version: string | null
          platform: string
          session_id: string | null
          timezone: string | null
          token: string
          token_sha256: string
          updated_at: string
          user_id: string
        }
        Insert: {
          app: string
          app_version: string
          created_at?: string
          device_model?: string | null
          disabled_at?: string | null
          disabled_reason?: string | null
          environment?: string
          failure_count?: number
          id?: string
          install_id: string
          last_failed_at?: string | null
          last_seen_at?: string
          last_successful_at?: string | null
          locale?: string | null
          notifications_enabled: boolean
          os_version?: string | null
          platform: string
          session_id?: string | null
          timezone?: string | null
          token: string
          token_sha256?: string
          updated_at?: string
          user_id: string
        }
        Update: {
          app?: string
          app_version?: string
          created_at?: string
          device_model?: string | null
          disabled_at?: string | null
          disabled_reason?: string | null
          environment?: string
          failure_count?: number
          id?: string
          install_id?: string
          last_failed_at?: string | null
          last_seen_at?: string
          last_successful_at?: string | null
          locale?: string | null
          notifications_enabled?: boolean
          os_version?: string | null
          platform?: string
          session_id?: string | null
          timezone?: string | null
          token?: string
          token_sha256?: string
          updated_at?: string
          user_id?: string
        }
        Relationships: []
      }
      push_subscriptions: {
        Row: {
          auth: string
          created_at: string
          endpoint: string
          failure_count: number
          id: string
          install_id: string | null
          last_failed_at: string | null
          last_successful_at: string | null
          p256dh: string
          session_id: string | null
          updated_at: string
          user_agent: string | null
          user_id: string
        }
        Insert: {
          auth: string
          created_at?: string
          endpoint: string
          failure_count?: number
          id?: string
          install_id?: string | null
          last_failed_at?: string | null
          last_successful_at?: string | null
          p256dh: string
          session_id?: string | null
          updated_at?: string
          user_agent?: string | null
          user_id: string
        }
        Update: {
          auth?: string
          created_at?: string
          endpoint?: string
          failure_count?: number
          id?: string
          install_id?: string | null
          last_failed_at?: string | null
          last_successful_at?: string | null
          p256dh?: string
          session_id?: string | null
          updated_at?: string
          user_agent?: string | null
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "push_subscriptions_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      reports: {
        Row: {
          appeal_deadline: string | null
          appeal_status: string | null
          business_id: string | null
          created_at: string
          created_by: string | null
          customer_phone: string | null
          customer_user_id: string | null
          description: string | null
          driver_id: string | null
          evidence_url: string | null
          id: string
          order_id: string | null
          refund_amount: number | null
          refund_completed_at: string | null
          refund_proof_path: string | null
          refund_status: string | null
          resolution_note: string | null
          resolved_at: string | null
          resolved_by: string | null
          status: Database["public"]["Enums"]["report_status"]
          type: Database["public"]["Enums"]["report_type"]
          updated_at: string
        }
        Insert: {
          appeal_deadline?: string | null
          appeal_status?: string | null
          business_id?: string | null
          created_at?: string
          created_by?: string | null
          customer_phone?: string | null
          customer_user_id?: string | null
          description?: string | null
          driver_id?: string | null
          evidence_url?: string | null
          id?: string
          order_id?: string | null
          refund_amount?: number | null
          refund_completed_at?: string | null
          refund_proof_path?: string | null
          refund_status?: string | null
          resolution_note?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: Database["public"]["Enums"]["report_status"]
          type: Database["public"]["Enums"]["report_type"]
          updated_at?: string
        }
        Update: {
          appeal_deadline?: string | null
          appeal_status?: string | null
          business_id?: string | null
          created_at?: string
          created_by?: string | null
          customer_phone?: string | null
          customer_user_id?: string | null
          description?: string | null
          driver_id?: string | null
          evidence_url?: string | null
          id?: string
          order_id?: string | null
          refund_amount?: number | null
          refund_completed_at?: string | null
          refund_proof_path?: string | null
          refund_status?: string | null
          resolution_note?: string | null
          resolved_at?: string | null
          resolved_by?: string | null
          status?: Database["public"]["Enums"]["report_status"]
          type?: Database["public"]["Enums"]["report_type"]
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "reports_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reports_created_by_fkey"
            columns: ["created_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reports_customer_user_id_fkey"
            columns: ["customer_user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reports_driver_id_fkey"
            columns: ["driver_id"]
            isOneToOne: false
            referencedRelation: "drivers"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reports_order_id_fkey"
            columns: ["order_id"]
            isOneToOne: false
            referencedRelation: "orders"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "reports_resolved_by_fkey"
            columns: ["resolved_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      restaurant_payments: {
        Row: {
          amount: number
          business_id: string
          created_at: string
          id: string
          note: string | null
          paid_at: string
          payment_method: string
          registered_by: string | null
        }
        Insert: {
          amount: number
          business_id: string
          created_at?: string
          id?: string
          note?: string | null
          paid_at: string
          payment_method: string
          registered_by?: string | null
        }
        Update: {
          amount?: number
          business_id?: string
          created_at?: string
          id?: string
          note?: string | null
          paid_at?: string
          payment_method?: string
          registered_by?: string | null
        }
        Relationships: [
          {
            foreignKeyName: "restaurant_payments_business_id_fkey"
            columns: ["business_id"]
            isOneToOne: false
            referencedRelation: "businesses"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "restaurant_payments_registered_by_fkey"
            columns: ["registered_by"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      retention_storage_tombstones: {
        Row: {
          bucket: string
          created_at: string
          deleted_at: string | null
          path: string
          source_id: string
          source_table: string
        }
        Insert: {
          bucket: string
          created_at?: string
          deleted_at?: string | null
          path: string
          source_id: string
          source_table: string
        }
        Update: {
          bucket?: string
          created_at?: string
          deleted_at?: string | null
          path?: string
          source_id?: string
          source_table?: string
        }
        Relationships: []
      }
      store_categories: {
        Row: {
          active: boolean
          icon: string
          id: string
          name: string
          slug: string
          sort_order: number
        }
        Insert: {
          active?: boolean
          icon: string
          id?: string
          name: string
          slug: string
          sort_order?: number
        }
        Update: {
          active?: boolean
          icon?: string
          id?: string
          name?: string
          slug?: string
          sort_order?: number
        }
        Relationships: []
      }
      store_events: {
        Row: {
          created_at: string
          id: number
          metadata: Json | null
          product_id: string | null
          ref: string | null
          search_term: string | null
          session_id: string
          type: string
        }
        Insert: {
          created_at?: string
          id?: never
          metadata?: Json | null
          product_id?: string | null
          ref?: string | null
          search_term?: string | null
          session_id: string
          type: string
        }
        Update: {
          created_at?: string
          id?: never
          metadata?: Json | null
          product_id?: string | null
          ref?: string | null
          search_term?: string | null
          session_id?: string
          type?: string
        }
        Relationships: [
          {
            foreignKeyName: "store_events_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "store_products"
            referencedColumns: ["id"]
          },
        ]
      }
      store_product_images: {
        Row: {
          created_at: string
          id: string
          position: number
          product_id: string
          thumb_url: string
          url: string
        }
        Insert: {
          created_at?: string
          id?: string
          position: number
          product_id: string
          thumb_url: string
          url: string
        }
        Update: {
          created_at?: string
          id?: string
          position?: number
          product_id?: string
          thumb_url?: string
          url?: string
        }
        Relationships: [
          {
            foreignKeyName: "store_product_images_product_id_fkey"
            columns: ["product_id"]
            isOneToOne: false
            referencedRelation: "store_products"
            referencedColumns: ["id"]
          },
        ]
      }
      store_products: {
        Row: {
          audience: string | null
          category_id: string | null
          code: string
          condition: string | null
          condition_score: number | null
          cover_focus_x: number
          cover_focus_y: number
          created_at: string
          description: string | null
          id: string
          is_clearance: boolean
          negotiable: boolean
          original_price: number | null
          price: number | null
          published_at: string | null
          seller_id: string | null
          size_label: string | null
          slug: string | null
          sold_at: string | null
          status: string
          title: string | null
          updated_at: string
        }
        Insert: {
          audience?: string | null
          category_id?: string | null
          code?: string
          condition?: string | null
          condition_score?: number | null
          cover_focus_x?: number
          cover_focus_y?: number
          created_at?: string
          description?: string | null
          id?: string
          is_clearance?: boolean
          negotiable?: boolean
          original_price?: number | null
          price?: number | null
          published_at?: string | null
          seller_id?: string | null
          size_label?: string | null
          slug?: string | null
          sold_at?: string | null
          status?: string
          title?: string | null
          updated_at?: string
        }
        Update: {
          audience?: string | null
          category_id?: string | null
          code?: string
          condition?: string | null
          condition_score?: number | null
          cover_focus_x?: number
          cover_focus_y?: number
          created_at?: string
          description?: string | null
          id?: string
          is_clearance?: boolean
          negotiable?: boolean
          original_price?: number | null
          price?: number | null
          published_at?: string | null
          seller_id?: string | null
          size_label?: string | null
          slug?: string | null
          sold_at?: string | null
          status?: string
          title?: string | null
          updated_at?: string
        }
        Relationships: [
          {
            foreignKeyName: "store_products_category_id_fkey"
            columns: ["category_id"]
            isOneToOne: false
            referencedRelation: "store_categories"
            referencedColumns: ["id"]
          },
          {
            foreignKeyName: "store_products_seller_id_fkey"
            columns: ["seller_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      terms_acceptance: {
        Row: {
          accepted_at: string
          id: string
          user_id: string
          version: string
        }
        Insert: {
          accepted_at?: string
          id?: string
          user_id: string
          version: string
        }
        Update: {
          accepted_at?: string
          id?: string
          user_id?: string
          version?: string
        }
        Relationships: [
          {
            foreignKeyName: "terms_acceptance_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      user_roles: {
        Row: {
          granted_at: string
          role: Database["public"]["Enums"]["user_role"]
          user_id: string
        }
        Insert: {
          granted_at?: string
          role: Database["public"]["Enums"]["user_role"]
          user_id: string
        }
        Update: {
          granted_at?: string
          role?: Database["public"]["Enums"]["user_role"]
          user_id?: string
        }
        Relationships: [
          {
            foreignKeyName: "user_roles_user_id_fkey"
            columns: ["user_id"]
            isOneToOne: false
            referencedRelation: "users"
            referencedColumns: ["id"]
          },
        ]
      }
      users: {
        Row: {
          created_at: string
          deleted_at: string | null
          email: string
          full_name: string | null
          id: string
          is_active: boolean
          primary_role: Database["public"]["Enums"]["user_role"]
          proofs_purged_at: string | null
          updated_at: string
        }
        Insert: {
          created_at?: string
          deleted_at?: string | null
          email: string
          full_name?: string | null
          id: string
          is_active?: boolean
          primary_role?: Database["public"]["Enums"]["user_role"]
          proofs_purged_at?: string | null
          updated_at?: string
        }
        Update: {
          created_at?: string
          deleted_at?: string | null
          email?: string
          full_name?: string | null
          id?: string
          is_active?: boolean
          primary_role?: Database["public"]["Enums"]["user_role"]
          proofs_purged_at?: string | null
          updated_at?: string
        }
        Relationships: []
      }
    }
    Views: {
      [_ in never]: never
    }
    Functions: {
      account_deletion_blockers: { Args: { p_user_id: string }; Returns: Json }
      admin_confirm_courier_remittance: {
        Args: { p_actor_user_id: string; p_courier_order_id: string }
        Returns: Json
      }
      admin_conversion_opportunity_stats: { Args: never; Returns: Json }
      admin_correct_delivery_band: {
        Args: {
          p_admin_user_id: string
          p_new_band: Database["public"]["Enums"]["distance_band"]
          p_order_id: string
        }
        Returns: Json
      }
      admin_metrics: { Args: { p_from: string; p_to: string }; Returns: Json }
      admin_online_orders_stats: {
        Args: { p_from?: string; p_to?: string }
        Returns: Json
      }
      admin_promo_free_delivery_stats: { Args: never; Returns: Json }
      advance_courier_order: {
        Args: {
          p_action: string
          p_actor_user_id: string
          p_cancel_reason?: Database["public"]["Enums"]["courier_cancel_reason"]
          p_courier_order_id: string
          p_payment_method?: string
        }
        Returns: Json
      }
      advance_order: {
        Args: {
          p_action: string
          p_actor_role: Database["public"]["Enums"]["user_role"]
          p_actor_user_id: string
          p_order_id: string
          p_params?: Json
        }
        Returns: Json
      }
      anonymize_old_cash_settlement_notes: {
        Args: { p_limit: number }
        Returns: number
      }
      anonymize_old_customer_incidents: {
        Args: { p_limit: number }
        Returns: number
      }
      anonymize_old_customer_strikes: {
        Args: { p_limit: number }
        Returns: number
      }
      apply_order_transfer: {
        Args: {
          p_final: Database["public"]["Enums"]["transfer_request_status"]
          p_req: Database["public"]["Tables"]["order_transfer_requests"]["Row"]
        }
        Returns: boolean
      }
      block_business: {
        Args: {
          p_by: string
          p_for_debt?: boolean
          p_id: string
          p_reason: string
        }
        Returns: Json
      }
      business_performance_metrics: {
        Args: { p_business_id: string; p_end: string; p_start: string }
        Returns: Json
      }
      cancel_customer_order: {
        Args: { p_customer_user_id: string; p_order_id: string }
        Returns: Json
      }
      cancel_expired_prepay_orders: { Args: never; Returns: number }
      capture_delivery_address: {
        Args: {
          p_accuracy_m?: number
          p_driver_user_id: string
          p_lat: number
          p_lng: number
          p_order_id: string
          p_reference?: string
        }
        Returns: Json
      }
      cart_item_free_delivery: {
        Args: { p_business_id: string; p_item_ids: string[] }
        Returns: boolean
      }
      claim_customer_phone: {
        Args: { p_challenge_id?: string; p_phone: string; p_user_id: string }
        Returns: Json
      }
      claim_ops_alert: {
        Args: { p_kind: string; p_window?: string }
        Returns: boolean
      }
      claim_outbox_events: {
        Args: { p_limit?: number }
        Returns: {
          out_attempts: number
          out_event_id: string
          out_event_type: string
          out_id: string
          out_payload: Json
        }[]
      }
      claim_push_event: {
        Args: { p_event_id: string }
        Returns: {
          aggregate_id: string
          event_type: string
          payload: Json
        }[]
      }
      close_drivers_outside_schedule: { Args: never; Returns: number }
      complete_push_event: { Args: { p_event_id: string }; Returns: boolean }
      confirm_delivery_payment: {
        Args: { p_actor_user_id: string; p_order_id: string }
        Returns: Json
      }
      confirm_order_cash: {
        Args: { p_business_user_id: string; p_settlement_id: string }
        Returns: Json
      }
      courier_has_available_driver: { Args: never; Returns: boolean }
      courier_service_status: { Args: never; Returns: Json }
      create_appeal_report: {
        Args: { p_description?: string; p_order_id: string }
        Returns: Json
      }
      create_business_manual_order: {
        Args: {
          p_address_directory_id?: string
          p_business_user_id: string
          p_cash_amount?: number
          p_client_pays_with?: number
          p_customer_name?: string
          p_customer_phone?: string
          p_delivery_distance_band?: Database["public"]["Enums"]["distance_band"]
          p_delivery_method: Database["public"]["Enums"]["delivery_method"]
          p_delivery_reference?: string
          p_payment_intent: Database["public"]["Enums"]["payment_intent"]
          p_prep_time_minutes?: number
          p_total_amount: number
          p_yape_amount?: number
        }
        Returns: Json
      }
      create_courier_order: {
        Args: {
          p_customer_user_id: string
          p_destination_lat: number
          p_destination_lng: number
          p_destination_name: string
          p_destination_phone: string
          p_destination_reference_text: string
          p_directory_business_id: string
          p_driver_note?: string
          p_is_fragile: boolean
          p_item_description: string
          p_origin_lat: number
          p_origin_lng: number
          p_origin_name: string
          p_origin_phone: string
          p_origin_reference_text: string
          p_payer: Database["public"]["Enums"]["courier_payer"]
          p_prepaid_confirmed: boolean
          p_ready_in_min: number
          p_requester_name: string
          p_requester_phone: string
          p_utm_source?: string
          p_weight_confirmed: boolean
        }
        Returns: Json
      }
      create_customer_incident: {
        Args: {
          p_description?: string
          p_incident_type: Database["public"]["Enums"]["incident_type"]
          p_order_id: string
          p_reported_by: string
          p_reported_by_role: string
        }
        Returns: {
          created_at: string
          customer_phone: string
          customer_user_id: string | null
          delivery_reference: string | null
          description: string | null
          id: string
          incident_type: Database["public"]["Enums"]["incident_type"]
          is_strike: boolean
          order_id: string | null
          reported_by: string | null
          reported_by_role: string | null
          review_result: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "customer_incidents"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_customer_order: {
        Args: {
          p_business_id: string
          p_client_pays_with?: number
          p_customer_gps_accuracy_m?: number
          p_customer_gps_distance_to_center_km?: number
          p_customer_gps_lat?: number
          p_customer_gps_lng?: number
          p_customer_gps_method?: string
          p_customer_name: string
          p_customer_notes?: string
          p_customer_phone: string
          p_customer_user_id: string
          p_delivery_accuracy_m?: number
          p_delivery_address: string
          p_delivery_confirmed_at?: string
          p_delivery_lat?: number
          p_delivery_lng?: number
          p_delivery_method: Database["public"]["Enums"]["delivery_method"]
          p_delivery_reference: string
          p_items: Json
          p_payment_intent: Database["public"]["Enums"]["payment_intent"]
          p_pickup_timing?: string
          p_source?: Database["public"]["Enums"]["order_source"]
        }
        Returns: Json
      }
      create_fallback_appeal_review: {
        Args: { p_order_id: string }
        Returns: Json
      }
      create_fraud_claim: {
        Args: {
          p_amount: number
          p_business_user_id: string
          p_evidence_url?: string
          p_order_id: string
          p_reason: string
        }
        Returns: {
          amount: number
          business_id: string
          created_at: string
          created_by: string | null
          evidence_url: string | null
          id: string
          order_id: string
          reason: string
          resolution_note: string | null
          resolved_at: string | null
          resolved_by: string | null
          status: Database["public"]["Enums"]["fraud_claim_status"]
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "fraud_coverage_claims"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      create_manual_order_idempotently: {
        Args: {
          p_args: Json
          p_business_user_id: string
          p_key: string
          p_request_hash: string
        }
        Returns: Json
      }
      create_order_idempotently: {
        Args: {
          p_args: Json
          p_key: string
          p_request_hash: string
          p_scope: string
          p_user_id: string
        }
        Returns: Json
      }
      create_order_review: {
        Args: {
          p_comment?: string
          p_order_id: string
          p_rating: number
          p_tags?: string[]
        }
        Returns: Json
      }
      create_order_review_for: {
        Args: {
          p_actor_user_id: string
          p_comment?: string
          p_order_id: string
          p_rating: number
          p_tags?: string[]
        }
        Returns: Json
      }
      current_business_id: { Args: never; Returns: string }
      current_customer_contraentrega_outcome: {
        Args: {
          p_customer_gps_lat?: number
          p_customer_gps_lng?: number
          p_customer_gps_method?: string
        }
        Returns: string
      }
      current_customer_promo_free_delivery: { Args: never; Returns: Json }
      current_customer_trusted_for_contraentrega: {
        Args: never
        Returns: boolean
      }
      current_driver_id: { Args: never; Returns: string }
      current_service_date: { Args: { p_at?: string }; Returns: string }
      current_user_has_role: {
        Args: { p_role: Database["public"]["Enums"]["user_role"] }
        Returns: boolean
      }
      current_user_role: { Args: never; Returns: string }
      customer_address_delete: { Args: { p_id: string }; Returns: boolean }
      customer_address_save: {
        Args: {
          p_id: string
          p_label: string
          p_lat: number
          p_line: string
          p_lng: number
          p_location_accuracy_m: number
          p_location_confirmed_at: string
          p_make_default?: boolean
          p_reference: string
        }
        Returns: string
      }
      customer_contraentrega_blocked: {
        Args: { p_phone: string; p_reference: string }
        Returns: boolean
      }
      customer_contraentrega_decision: {
        Args: { p_customer_user_id: string }
        Returns: string
      }
      customer_gps_in_coverage: {
        Args: { p_lat: number; p_lng: number; p_method: string }
        Returns: boolean
      }
      customer_is_blocked: {
        Args: { p_phone: string; p_user_id: string }
        Returns: boolean
      }
      customer_requires_prepayment: {
        Args: { p_phone: string; p_reference: string; p_user_id: string }
        Returns: boolean
      }
      customer_trusted_for_contraentrega: {
        Args: { p_customer_user_id: string }
        Returns: boolean
      }
      delete_customer_account: { Args: { p_user_id: string }; Returns: Json }
      deliver_order_cash: {
        Args: { p_driver_user_id: string; p_order_id: string }
        Returns: Json
      }
      delivery_band_for_point: {
        Args: { p_lat: number; p_lng: number }
        Returns: Database["public"]["Enums"]["distance_band"]
      }
      delivery_payment_proof_next_attempt: {
        Args: { p_customer_user_id: string; p_order_id: string }
        Returns: number
      }
      derive_business_primary_capability: {
        Args: {
          p_accepts_web_delivery: boolean
          p_accepts_web_pickup: boolean
          p_publishes_catalog: boolean
          p_uses_tindivo_drivers: boolean
        }
        Returns: Database["public"]["Enums"]["business_primary_capability"]
      }
      dismiss_order_review_for: {
        Args: { p_actor_user_id: string; p_order_id: string }
        Returns: boolean
      }
      dispute_cash_settlement: {
        Args: {
          p_business_user_id: string
          p_id: string
          p_note: string
          p_reported_amount: number
        }
        Returns: Json
      }
      driver_businesses: {
        Args: never
        Returns: {
          accent_color: string
          address: string
          coordinates_lat: number
          coordinates_lng: number
          id: string
          logo_url: string
          name: string
          phone: string
        }[]
      }
      driver_courier_step: {
        Args: {
          p_actor_user_id: string
          p_cancel_reason?: Database["public"]["Enums"]["courier_cancel_reason"]
          p_courier_order_id: string
          p_expected_accepted_at?: string
          p_payment_method?: string
          p_step: string
        }
        Returns: Json
      }
      driver_remit_courier_fee: {
        Args: { p_actor_user_id: string; p_courier_order_id: string }
        Returns: Json
      }
      effective_max_change: { Args: { p_business_id: string }; Returns: number }
      enqueue_overdue_orders: { Args: never; Returns: number }
      enqueue_queued_orders: { Args: never; Returns: number }
      expire_courier_orders: { Args: never; Returns: number }
      expire_order: {
        Args: {
          p_order_id: string
          p_reason: Database["public"]["Enums"]["cancel_reason"]
        }
        Returns: Json
      }
      expire_order_transfers: { Args: never; Returns: number }
      extend_order_prep: {
        Args: { p_business_user_id: string; p_order_id: string }
        Returns: Json
      }
      f_unaccent: { Args: { p_text: string }; Returns: string }
      finish_proof_purge: { Args: { p_user_id: string }; Returns: Json }
      fraud_claim_retention_apply: {
        Args: { p_claim_id: string }
        Returns: string
      }
      generate_courier_short_id: { Args: never; Returns: string }
      generate_short_id: { Args: never; Returns: string }
      geo_distance_km: {
        Args: { p_lat1: number; p_lat2: number; p_lng1: number; p_lng2: number }
        Returns: number
      }
      get_courier_tracking: { Args: { p_short_id: string }; Returns: Json }
      get_order_intake_status: {
        Args: { p_custom_time?: string }
        Returns: Json
      }
      get_pending_review: { Args: never; Returns: Json }
      get_tracking: { Args: { p_short_id: string }; Returns: Json }
      is_published_business: {
        Args: { p_business_id: string }
        Returns: boolean
      }
      is_within_courier_schedule: { Args: never; Returns: boolean }
      is_within_order_intake_window: {
        Args: { p_custom_time?: string }
        Returns: boolean
      }
      is_within_platform_schedule: { Args: never; Returns: boolean }
      keep_phone_restrictions: {
        Args: { p_phone: string; p_source: string; p_user_id: string }
        Returns: undefined
      }
      lift_phone_restriction: {
        Args: {
          p_admin_user_id: string
          p_reason: string
          p_restriction_id: string
        }
        Returns: Json
      }
      list_fraud_claim_retention_due: {
        Args: { p_after_id?: string; p_limit: number }
        Returns: {
          row_id: string
        }[]
      }
      list_proof_purge_due: {
        Args: {
          p_after_deleted_at?: string
          p_after_user_id?: string
          p_limit: number
        }
        Returns: {
          deleted_at: string
          user_id: string
        }[]
      }
      list_report_retention_due: {
        Args: { p_after_id?: string; p_limit: number }
        Returns: {
          row_id: string
        }[]
      }
      list_store_products: {
        Args: {
          p_category?: string
          p_condition?: string
          p_order?: string
          p_query?: string
        }
        Returns: Json
      }
      list_store_sold: { Args: { p_limit?: number }; Returns: Json }
      list_user_proof_objects: {
        Args: { p_user_id: string }
        Returns: {
          bucket_id: string
          name: string
        }[]
      }
      manual_order_money: {
        Args: {
          p_cash_amount: number
          p_client_pays_with: number
          p_delivery_fee: number
          p_payment_intent: Database["public"]["Enums"]["payment_intent"]
          p_total_amount: number
          p_yape_amount: number
        }
        Returns: Json
      }
      mark_appeal_in_review: { Args: { p_report_id: string }; Returns: Json }
      mark_pickup_notified: {
        Args: { p_business_user_id: string; p_order_id: string }
        Returns: Json
      }
      menu_item_free_delivery_day: {
        Args: { p_at?: string; p_free_delivery_days: number[] }
        Returns: boolean
      }
      menu_item_free_delivery_until: {
        Args: { p_at?: string; p_free_delivery_until: string }
        Returns: boolean
      }
      menu_item_in_window: {
        Args: {
          p_at?: string
          p_days: number[]
          p_from: string
          p_grace_min?: number
          p_to: string
        }
        Returns: boolean
      }
      menu_item_orderable_now: {
        Args: { p_days: number[]; p_from: string; p_to: string }
        Returns: boolean
      }
      order_cash_owed: {
        Args: { o: Database["public"]["Tables"]["orders"]["Row"] }
        Returns: number
      }
      pause_business_orders: {
        Args: { p_business_user_id: string; p_minutes?: number }
        Returns: Json
      }
      personal_data_inventory: {
        Args: never
        Returns: {
          column_name: string
          data_type: string
          table_name: string
        }[]
      }
      point_in_coverage_polygon: {
        Args: { p_lat: number; p_lng: number }
        Returns: boolean
      }
      point_in_ring: {
        Args: { p_lat: number; p_lng: number; p_ring: Json }
        Returns: boolean
      }
      post_push_dispatch: {
        Args: {
          p_aggregate_id: string
          p_event_id: string
          p_event_type: string
          p_payload: Json
        }
        Returns: boolean
      }
      prepay_proof_next_attempt: {
        Args: { p_customer_user_id: string; p_order_id: string }
        Returns: number
      }
      proof_purge_kept: {
        Args: { p_user_id: string }
        Returns: {
          name: string
        }[]
      }
      proof_purge_precheck: { Args: { p_user_id: string }; Returns: string }
      prune_creation_idempotency: { Args: never; Returns: number }
      prune_push_devices: { Args: never; Returns: number }
      purge_old_address_directory: {
        Args: { p_limit: number }
        Returns: number
      }
      purge_old_admin_alerts: { Args: { p_limit: number }; Returns: number }
      purge_old_phone_assignments: {
        Args: { p_limit: number }
        Returns: number
      }
      purge_old_phone_restrictions: {
        Args: { p_limit: number }
        Returns: number
      }
      purge_old_push_delivery_log: {
        Args: { p_limit: number }
        Returns: number
      }
      purge_old_store_events: { Args: { p_limit: number }; Returns: number }
      push_event_types: { Args: never; Returns: string[] }
      push_retry_settings: {
        Args: { p_require_since: boolean }
        Returns: Record<string, unknown>
      }
      push_token_hash: { Args: { p_token: string }; Returns: string }
      queue_lead_minutes: { Args: never; Returns: number }
      record_native_push_result: {
        Args: {
          p_device_id: string
          p_outcome: string
          p_reason: string
          p_token: string
        }
        Returns: boolean
      }
      record_push_undelivered: {
        Args: {
          p_count: number
          p_event_types: string
          p_first_event_id: string
        }
        Returns: undefined
      }
      redact_personal_json: { Args: { j: Json }; Returns: Json }
      refresh_customer_profile_risk: {
        Args: { p_phone: string; p_user_id: string }
        Returns: undefined
      }
      register_appeal_refund: {
        Args: {
          p_admin_user_id: string
          p_amount: number
          p_refund_proof_path: string
          p_report_id: string
        }
        Returns: Json
      }
      register_delivery_payment_proof: {
        Args: { p_customer_user_id: string; p_order_id: string; p_path: string }
        Returns: Json
      }
      register_prepay_proof: {
        Args: { p_customer_user_id: string; p_order_id: string; p_path: string }
        Returns: Json
      }
      register_push_device: {
        Args: {
          p_actor_user_id: string
          p_app: string
          p_app_version: string
          p_device_model: string
          p_environment: string
          p_install_id: string
          p_locale: string
          p_notifications_enabled: boolean
          p_os_version: string
          p_platform: string
          p_session_id?: string
          p_timezone: string
          p_token: string
        }
        Returns: {
          app: string
          app_version: string
          created_at: string
          device_model: string | null
          disabled_at: string | null
          disabled_reason: string | null
          environment: string
          failure_count: number
          id: string
          install_id: string
          last_failed_at: string | null
          last_seen_at: string
          last_successful_at: string | null
          locale: string | null
          notifications_enabled: boolean
          os_version: string | null
          platform: string
          session_id: string | null
          timezone: string | null
          token: string
          token_sha256: string
          updated_at: string
          user_id: string
        }
        SetofOptions: {
          from: "*"
          to: "push_devices"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      reject_delivery_payment_proof: {
        Args: {
          p_actor_user_id: string
          p_attempt: number
          p_order_id: string
          p_reason_code: string
        }
        Returns: Json
      }
      release_phone_code: {
        Args: { p_attempt_id: string; p_user_id: string }
        Returns: boolean
      }
      reorder_store_images: {
        Args: { p_ids: string[]; p_product_id: string }
        Returns: undefined
      }
      report_retention_apply: { Args: { p_report_id: string }; Returns: string }
      request_order_transfer: {
        Args: {
          p_order_id: string
          p_reason?: string
          p_to_driver_user_id: string
        }
        Returns: Json
      }
      request_order_validation: {
        Args: { p_business_user_id: string; p_order_id: string }
        Returns: {
          address_directory_id: string | null
          appears_in_queue_at: string | null
          arrived_at_customer_accuracy_m: number | null
          arrived_at_customer_at: string | null
          arrived_at_customer_lat: number | null
          arrived_at_customer_lng: number | null
          assigned_at: string | null
          awaiting_payment_at: string | null
          business_id: string
          business_notes: string | null
          cancel_note: string | null
          cancel_reason: Database["public"]["Enums"]["cancel_reason"] | null
          cancel_reason_detail: string | null
          cancelled_at: string | null
          cancelled_by: string | null
          cash_amount: number | null
          cash_owed_at_delivery: number | null
          cash_settlement_id: string | null
          change_advanced: number | null
          change_to_give: number | null
          client_pays_with: number | null
          client_platform: string | null
          commission_amount: number | null
          comprobante_prepago_url: string | null
          confirmed_at: string | null
          created_at: string
          customer_gps_accuracy_m: number | null
          customer_gps_distance_to_center_km: number | null
          customer_gps_lat: number | null
          customer_gps_lng: number | null
          customer_gps_method: string | null
          customer_gps_validated_at: string | null
          customer_name: string | null
          customer_notes: string | null
          customer_phone: string | null
          customer_user_id: string | null
          delivered_at: string | null
          delivery_address: string | null
          delivery_coordinates_accuracy_m: number | null
          delivery_coordinates_lat: number | null
          delivery_coordinates_lng: number | null
          delivery_distance_band:
            | Database["public"]["Enums"]["distance_band"]
            | null
          delivery_fee: number
          delivery_fee_charged: number | null
          delivery_fee_source: string | null
          delivery_location_confirmed_at: string | null
          delivery_maps_url: string | null
          delivery_method: Database["public"]["Enums"]["delivery_method"]
          delivery_reference: string | null
          driver_id: string | null
          driver_notes: string | null
          estimated_ready_at: string | null
          heading_at: string | null
          id: string
          is_manual: boolean | null
          occupancy_slots: number
          order_amount: number
          order_number: number
          payment_intent: Database["public"]["Enums"]["payment_intent"]
          payment_proof_status: string | null
          payment_real: Database["public"]["Enums"]["payment_real"] | null
          payment_verified_at: string | null
          payment_verified_by: string | null
          pending_acceptance_at: string | null
          picked_up_at: string | null
          pickup_timing: string | null
          prep_extended_at: string | null
          prep_extension_count: number
          prep_time_minutes: number | null
          preparing_at: string | null
          proof_attempt: number
          queue_notified_at: string | null
          ready_early_at: string | null
          ready_early_used: boolean
          ready_for_pickup_at: string | null
          rejected_at: string | null
          rejected_by: string | null
          rejection_reason_code: string | null
          rejection_reason_text: string | null
          requires_validation: boolean
          risk_flags: Json
          short_id: string
          source: Database["public"]["Enums"]["order_source"]
          status: Database["public"]["Enums"]["order_status"]
          tindivo_commission: number | null
          tracking_link_sent_at: string | null
          tracking_link_sent_by: string | null
          updated_at: string
          urgent_since: string | null
          validated_at: string | null
          validated_by: string | null
          validating_at: string | null
          validation_context: string | null
          validation_reason_code: string | null
          validation_result: string | null
          waiting_at_restaurant_at: string | null
          waiting_driver_at: string | null
          yape_amount: number | null
          yape_confirmed: boolean
        }
        SetofOptions: {
          from: "*"
          to: "orders"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      reserve_phone_code: {
        Args: { p_max: number; p_phone: string; p_user_id: string }
        Returns: string
      }
      resolve_appeal: {
        Args: { p_note?: string; p_report_id: string; p_resolution: string }
        Returns: Json
      }
      resolve_cash_settlement: {
        Args: {
          p_admin_user_id: string
          p_id: string
          p_note: string
          p_resolved_amount: number
        }
        Returns: Json
      }
      resolve_fraud_claim: {
        Args: {
          p_approve: boolean
          p_claim_id: string
          p_note?: string
          p_resolver: string
        }
        Returns: {
          amount: number
          business_id: string
          created_at: string
          created_by: string | null
          evidence_url: string | null
          id: string
          order_id: string
          reason: string
          resolution_note: string | null
          resolved_at: string | null
          resolved_by: string | null
          status: Database["public"]["Enums"]["fraud_claim_status"]
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "fraud_coverage_claims"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      respond_order_transfer: {
        Args: {
          p_accept: boolean
          p_request_id: string
          p_responder_user_id: string
        }
        Returns: Json
      }
      resume_business_orders: {
        Args: { p_business_user_id: string }
        Returns: Json
      }
      retention_cash_cutoff: { Args: never; Returns: string }
      retention_cutoff: { Args: { p_key: string }; Returns: string }
      retention_fraud_claim_due: {
        Args: {
          p_claim: Database["public"]["Tables"]["fraud_coverage_claims"]["Row"]
          p_cutoff: string
        }
        Returns: boolean
      }
      retention_fraud_claim_open: {
        Args: {
          p_claim: Database["public"]["Tables"]["fraud_coverage_claims"]["Row"]
          p_cutoff: string
        }
        Returns: boolean
      }
      retention_lock_path: { Args: { p_path: string }; Returns: undefined }
      retention_order_money_open: {
        Args: { p_cutoff: string; p_order_id: string }
        Returns: boolean
      }
      retention_pending_tombstones: {
        Args: {
          p_after_bucket?: string
          p_after_path?: string
          p_limit: number
        }
        Returns: {
          bucket: string
          path: string
          source_table: string
        }[]
      }
      retention_ref_in_use: { Args: { p_ref: string }; Returns: boolean }
      retention_ref_is_path: { Args: { p_ref: string }; Returns: boolean }
      retention_ref_objects: {
        Args: { p_ref: string }
        Returns: {
          bucket: string
          path: string
        }[]
      }
      retention_ref_shared: {
        Args: { p_id: string; p_ref: string; p_source: string }
        Returns: boolean
      }
      retention_refund_open: {
        Args: { p_cutoff: string; p_order_id: string }
        Returns: boolean
      }
      retention_report_due: {
        Args: {
          p_cutoff: string
          p_report: Database["public"]["Tables"]["reports"]["Row"]
        }
        Returns: boolean
      }
      retention_report_open: {
        Args: {
          p_cutoff: string
          p_report: Database["public"]["Tables"]["reports"]["Row"]
        }
        Returns: boolean
      }
      retention_tombstone_done: {
        Args: { p_bucket: string; p_path: string }
        Returns: undefined
      }
      retention_tombstone_ref: {
        Args: { p_ref: string; p_row_id: string; p_source: string }
        Returns: number
      }
      retention_window_start: { Args: { p_key: string }; Returns: string }
      retry_push_dispatch: { Args: never; Returns: number }
      review_customer_incident: {
        Args: { p_incident_id: string; p_result: string; p_reviewer: string }
        Returns: {
          created_at: string
          customer_phone: string
          customer_user_id: string | null
          delivery_reference: string | null
          description: string | null
          id: string
          incident_type: Database["public"]["Enums"]["incident_type"]
          is_strike: boolean
          order_id: string | null
          reported_by: string | null
          reported_by_role: string | null
          review_result: string | null
          reviewed_at: string | null
          reviewed_by: string | null
          updated_at: string
        }
        SetofOptions: {
          from: "*"
          to: "customer_incidents"
          isOneToOne: true
          isSetofReturn: false
        }
      }
      review_pending_for: { Args: { p_actor_user_id: string }; Returns: Json }
      search_address_directory: {
        Args: { p_phone: string }
        Returns: {
          customer_name: string
          has_gps: boolean
          id: string
          is_default: boolean
          last_used_at: string
          lat: number
          lng: number
          phone: string
          reference: string
          times_used: number
        }[]
      }
      search_catalog: {
        Args: { p_limit?: number; p_query: string }
        Returns: Json
      }
      set_driver_availability: {
        Args: { p_available: boolean; p_user_id: string }
        Returns: Json
      }
      settle_business_charges: {
        Args: {
          p_admin_user_id?: string
          p_business_id: string
          p_charge_ids: string[]
          p_note?: string
          p_payment_method?: string
          p_total_amount: number
        }
        Returns: Json
      }
      slugify: { Args: { p_text: string }; Returns: string }
      store_event_counts: {
        Args: never
        Returns: {
          product_id: string
          views: number
          whatsapp_clicks: number
        }[]
      }
      store_make_slug: {
        Args: { p_code: string; p_title: string }
        Returns: string
      }
      store_metrics: { Args: never; Returns: Json }
      unblock_business: { Args: { p_by: string; p_id: string }; Returns: Json }
      unregister_push_device: {
        Args: { p_actor_user_id: string; p_install_id: string }
        Returns: boolean
      }
      update_business_manual_order: {
        Args: {
          p_business_user_id: string
          p_cash_amount?: number
          p_client_pays_with?: number
          p_customer_name?: string
          p_customer_phone?: string
          p_delivery_reference?: string
          p_expected_updated_at: string
          p_order_id: string
          p_payment_intent: Database["public"]["Enums"]["payment_intent"]
          p_reason?: string
          p_total_amount: number
          p_yape_amount?: number
        }
        Returns: Json
      }
      validate_order: {
        Args: {
          p_actor_role: Database["public"]["Enums"]["user_role"]
          p_actor_user_id: string
          p_order_id: string
          p_pass: boolean
          p_prep_time_minutes?: number
          p_reason?: string
          p_reason_code?: string
        }
        Returns: Json
      }
    }
    Enums: {
      address_source:
        | "backfill"
        | "driver_verified"
        | "admin_curated"
        | "business_created"
      business_primary_capability:
        | "drivers_only"
        | "catalog_pickup"
        | "catalog_delivery"
        | "catalog_full"
        | "pickup_local"
        | "catalog_only"
      cancel_reason:
        | "pending_acceptance_timeout"
        | "validation_timeout"
        | "prepay_timeout"
        | "business_cancelled"
        | "admin_cancelled"
        | "customer_cancelled"
        | "no_show"
        | "proof_rejected_final"
      cash_settlement_status:
        | "pending"
        | "pending_confirmation"
        | "confirmed"
        | "disputed"
        | "resolved"
        | "auto_assumed_confirmed"
      courier_cancel_reason:
        | "no_driver"
        | "driver_rejected"
        | "not_ready"
        | "transport_unpaid"
        | "customer_cancelled"
        | "unreachable"
        | "other"
      courier_payer: "origin" | "destination"
      courier_status:
        | "requested"
        | "accepted"
        | "heading_to_pickup"
        | "at_pickup"
        | "picked_up"
        | "heading_to_dropoff"
        | "delivered"
        | "cancelled"
      delivery_method: "delivery" | "pickup"
      directory_business_category:
        | "chicken_grill"
        | "chifa"
        | "pizza_burgers"
        | "snacks"
        | "desserts"
        | "drinks_liquor"
        | "pharmacy"
        | "bodega"
        | "other"
      distance_band: "near" | "far"
      fraud_claim_status: "pending" | "approved" | "rejected"
      incident_type:
        | "no_show"
        | "fake_address"
        | "customer_abuse"
        | "payment_fraud"
        | "rejected_proof"
        | "other"
        | "fraud_attempt"
      map_landmark_category:
        | "salud"
        | "farmacia"
        | "mercado"
        | "educacion"
        | "religioso"
        | "deporte"
        | "recreacion"
        | "gobierno"
        | "restaurante"
        | "hotel"
        | "comercio"
        | "otro"
      order_source: "customer_pwa" | "business_manual"
      order_status:
        | "validando"
        | "pending_acceptance"
        | "confirmed"
        | "preparing"
        | "waiting_driver"
        | "heading_to_restaurant"
        | "waiting_at_restaurant"
        | "picked_up"
        | "ready_for_pickup"
        | "delivered"
        | "cancelled"
        | "awaiting_payment"
      payment_intent:
        | "prepaid"
        | "pending_yape"
        | "pending_cash"
        | "pending_mixed"
      payment_real:
        | "paid_prepaid"
        | "paid_yape"
        | "paid_cash"
        | "paid_mixed"
        | "unpaid"
        | "refunded"
      payment_wallet: "yape" | "plin"
      report_status: "open" | "resolved" | "dismissed"
      report_type:
        | "no_show"
        | "rejected_proof_disputed"
        | "cash_difference"
        | "restaurant_fake"
        | "strike_reactivation"
        | "advance_dispute"
        | "prepay_refund_review"
      settlement_status: "pending" | "paid" | "overdue" | "cancelled"
      transfer_request_status:
        | "pending"
        | "accepted"
        | "rejected"
        | "expired"
        | "invalidated"
      user_role: "customer" | "business" | "driver" | "admin"
      vehicle_type: "moto" | "bici" | "pie" | "auto"
    }
    CompositeTypes: {
      [_ in never]: never
    }
  }
}

type DatabaseWithoutInternals = Omit<Database, "__InternalSupabase">

type DefaultSchema = DatabaseWithoutInternals[Extract<keyof Database, "public">]

export type Tables<
  DefaultSchemaTableNameOrOptions extends
    | keyof (DefaultSchema["Tables"] & DefaultSchema["Views"])
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
        DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? (DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"] &
      DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Views"])[TableName] extends {
      Row: infer R
    }
    ? R
    : never
  : DefaultSchemaTableNameOrOptions extends keyof (DefaultSchema["Tables"] &
        DefaultSchema["Views"])
    ? (DefaultSchema["Tables"] &
        DefaultSchema["Views"])[DefaultSchemaTableNameOrOptions] extends {
        Row: infer R
      }
      ? R
      : never
    : never

export type TablesInsert<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Insert: infer I
    }
    ? I
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Insert: infer I
      }
      ? I
      : never
    : never

export type TablesUpdate<
  DefaultSchemaTableNameOrOptions extends
    | keyof DefaultSchema["Tables"]
    | { schema: keyof DatabaseWithoutInternals },
  TableName extends DefaultSchemaTableNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"]
    : never = never,
> = DefaultSchemaTableNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaTableNameOrOptions["schema"]]["Tables"][TableName] extends {
      Update: infer U
    }
    ? U
    : never
  : DefaultSchemaTableNameOrOptions extends keyof DefaultSchema["Tables"]
    ? DefaultSchema["Tables"][DefaultSchemaTableNameOrOptions] extends {
        Update: infer U
      }
      ? U
      : never
    : never

export type Enums<
  DefaultSchemaEnumNameOrOptions extends
    | keyof DefaultSchema["Enums"]
    | { schema: keyof DatabaseWithoutInternals },
  EnumName extends DefaultSchemaEnumNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"]
    : never = never,
> = DefaultSchemaEnumNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[DefaultSchemaEnumNameOrOptions["schema"]]["Enums"][EnumName]
  : DefaultSchemaEnumNameOrOptions extends keyof DefaultSchema["Enums"]
    ? DefaultSchema["Enums"][DefaultSchemaEnumNameOrOptions]
    : never

export type CompositeTypes<
  PublicCompositeTypeNameOrOptions extends
    | keyof DefaultSchema["CompositeTypes"]
    | { schema: keyof DatabaseWithoutInternals },
  CompositeTypeName extends PublicCompositeTypeNameOrOptions extends {
    schema: keyof DatabaseWithoutInternals
  }
    ? keyof DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"]
    : never = never,
> = PublicCompositeTypeNameOrOptions extends {
  schema: keyof DatabaseWithoutInternals
}
  ? DatabaseWithoutInternals[PublicCompositeTypeNameOrOptions["schema"]]["CompositeTypes"][CompositeTypeName]
  : PublicCompositeTypeNameOrOptions extends keyof DefaultSchema["CompositeTypes"]
    ? DefaultSchema["CompositeTypes"][PublicCompositeTypeNameOrOptions]
    : never

export const Constants = {
  public: {
    Enums: {
      address_source: [
        "backfill",
        "driver_verified",
        "admin_curated",
        "business_created",
      ],
      business_primary_capability: [
        "drivers_only",
        "catalog_pickup",
        "catalog_delivery",
        "catalog_full",
        "pickup_local",
        "catalog_only",
      ],
      cancel_reason: [
        "pending_acceptance_timeout",
        "validation_timeout",
        "prepay_timeout",
        "business_cancelled",
        "admin_cancelled",
        "customer_cancelled",
        "no_show",
        "proof_rejected_final",
      ],
      cash_settlement_status: [
        "pending",
        "pending_confirmation",
        "confirmed",
        "disputed",
        "resolved",
        "auto_assumed_confirmed",
      ],
      courier_cancel_reason: [
        "no_driver",
        "driver_rejected",
        "not_ready",
        "transport_unpaid",
        "customer_cancelled",
        "unreachable",
        "other",
      ],
      courier_payer: ["origin", "destination"],
      courier_status: [
        "requested",
        "accepted",
        "heading_to_pickup",
        "at_pickup",
        "picked_up",
        "heading_to_dropoff",
        "delivered",
        "cancelled",
      ],
      delivery_method: ["delivery", "pickup"],
      directory_business_category: [
        "chicken_grill",
        "chifa",
        "pizza_burgers",
        "snacks",
        "desserts",
        "drinks_liquor",
        "pharmacy",
        "bodega",
        "other",
      ],
      distance_band: ["near", "far"],
      fraud_claim_status: ["pending", "approved", "rejected"],
      incident_type: [
        "no_show",
        "fake_address",
        "customer_abuse",
        "payment_fraud",
        "rejected_proof",
        "other",
        "fraud_attempt",
      ],
      map_landmark_category: [
        "salud",
        "farmacia",
        "mercado",
        "educacion",
        "religioso",
        "deporte",
        "recreacion",
        "gobierno",
        "restaurante",
        "hotel",
        "comercio",
        "otro",
      ],
      order_source: ["customer_pwa", "business_manual"],
      order_status: [
        "validando",
        "pending_acceptance",
        "confirmed",
        "preparing",
        "waiting_driver",
        "heading_to_restaurant",
        "waiting_at_restaurant",
        "picked_up",
        "ready_for_pickup",
        "delivered",
        "cancelled",
        "awaiting_payment",
      ],
      payment_intent: [
        "prepaid",
        "pending_yape",
        "pending_cash",
        "pending_mixed",
      ],
      payment_real: [
        "paid_prepaid",
        "paid_yape",
        "paid_cash",
        "paid_mixed",
        "unpaid",
        "refunded",
      ],
      payment_wallet: ["yape", "plin"],
      report_status: ["open", "resolved", "dismissed"],
      report_type: [
        "no_show",
        "rejected_proof_disputed",
        "cash_difference",
        "restaurant_fake",
        "strike_reactivation",
        "advance_dispute",
        "prepay_refund_review",
      ],
      settlement_status: ["pending", "paid", "overdue", "cancelled"],
      transfer_request_status: [
        "pending",
        "accepted",
        "rejected",
        "expired",
        "invalidated",
      ],
      user_role: ["customer", "business", "driver", "admin"],
      vehicle_type: ["moto", "bici", "pie", "auto"],
    },
  },
} as const

